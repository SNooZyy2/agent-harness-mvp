import type { LearnRequest, LearnResponse, HarnessDb } from '../shared/types.js';
import type { PatternRegistrar, LearnedPattern } from './pattern-registration.js';
import { NativeAccelerator } from '../sidecar/native-accelerator.js';
import { hashActivations } from '../shared/hash-embed.js';

/**
 * TrajectoryRecorder — records task outcomes as SONA trajectories (ADR-003).
 *
 * When native @ruvector/sona is available:
 *   1. beginTrajectory with hash embedding of task description
 *   2. endTrajectory with computed quality score
 *   3. Periodically tick() for background K-means++ pattern extraction
 *   4. After tick(), extract patterns and register as router intents (ADR-003 Part 3/7)
 *
 * When native is unavailable:
 *   - Records to harness.db only (no SONA learning, just storage)
 *
 * Quality score formula (ADR-003):
 *   quality = clamp(0, 1,
 *     findings_weight × min(1, findings_count / 3)
 *     + depth_weight × (lines_analyzed / total_lines)
 *     + severity_weight × has_high_severity
 *   )
 */

interface SonaEngineLike {
  beginTrajectory(activations: number[]): number;
  endTrajectory(trajId: number, quality: number): void;
  tick(): void;
  forceLearn(): void;
  getStats(): string;
  isEnabled(): boolean;
}

const FINDINGS_WEIGHT = 0.5;
const DEPTH_WEIGHT = 0.3;
const SEVERITY_WEIGHT = 0.2;

interface RecorderDeps {
  patternRegistrar: PatternRegistrar | null;
}

export class TrajectoryRecorder {
  private sonaEngine: SonaEngineLike | null = null;
  private readonly harnessDb: HarnessDb;
  private readonly accelerator: NativeAccelerator;
  private patternRegistrar: PatternRegistrar | null;
  private trajectoryCount = 0;
  private tickInterval: ReturnType<typeof setInterval> | null = null;

  constructor(accelerator: NativeAccelerator, harnessDb: HarnessDb, deps?: Partial<RecorderDeps>) {
    this.accelerator = accelerator;
    this.harnessDb = harnessDb;
    this.patternRegistrar = deps?.patternRegistrar ?? null;
    this.initSona();
  }

  /** Wire in the PatternRegistrar after construction (for circular dependency resolution). */
  setPatternRegistrar(registrar: PatternRegistrar): void {
    this.patternRegistrar = registrar;
  }

  private initSona(): void {
    const sonaMod = this.accelerator.getNativeModule<{
      SonaEngine: new (dims: number) => SonaEngineLike;
    }>('sona');

    if (sonaMod?.SonaEngine) {
      try {
        this.sonaEngine = new sonaMod.SonaEngine(384);
        // Tick every 5 minutes for background learning (ADR-003: override native 1h default)
        this.tickInterval = setInterval(() => this.backgroundLearningCycle(), 5 * 60 * 1000);
      } catch {
        this.sonaEngine = null;
      }
    }
  }

  record(request: LearnRequest): LearnResponse {
    const quality = computeQuality(request);
    const diverged = request.recommendedModel !== undefined &&
      request.recommendedModel !== request.model;

    // Record to SONA if available
    let sonaTrajectoryId: number | null = null;
    if (this.sonaEngine) {
      try {
        const activations = hashActivations(request.taskDescription);
        sonaTrajectoryId = this.sonaEngine.beginTrajectory(activations);
        this.sonaEngine.endTrajectory(sonaTrajectoryId, quality);
      } catch {
        // SONA failure is non-fatal — still record to DB
        sonaTrajectoryId = null;
      }
    }

    // Auto-tick every 10 trajectories (ADR-003: whichever comes first, 10 or 5min)
    // Runs async via setImmediate to avoid blocking the /learn response (ADR-003: non-blocking)
    this.trajectoryCount++;
    if (this.sonaEngine && this.trajectoryCount % 10 === 0) {
      setImmediate(() => this.backgroundLearningCycle());
    }

    // Record to harness.db — atomic transaction for multi-table writes (ADR-001)
    const trajectoryStmt = this.harnessDb.db.prepare(`
      INSERT INTO sona_trajectories (trajectory_id, session_id, task_description, model, quality, outcome, duration_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const decisionStmt = this.harnessDb.db.prepare(`
      INSERT INTO routing_decisions (trajectory_id, session_id, recommended_model, actual_model, quality, confidence, basis, diverged, is_shadow, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const divergenceStmt = this.harnessDb.db.prepare(`
      INSERT INTO routing_divergences (session_id, task_category, recommended_model, actual_model, outcome, quality)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const recordAll = this.harnessDb.db.transaction(() => {
      const result = trajectoryStmt.run(
        sonaTrajectoryId ?? 0,
        request.sessionId ?? null,
        request.taskDescription,
        request.model,
        quality,
        request.outcome ?? 'success',
        request.durationMs ?? null,
      );
      const trajectoryId = Number(result.lastInsertRowid);

      if (request.recommendedModel) {
        decisionStmt.run(
          trajectoryId,
          request.sessionId ?? null,
          request.recommendedModel,
          request.model,
          quality,
          request.routeConfidence ?? 0.5,
          request.routeBasis ?? 'heuristic',
          diverged ? 1 : 0,
          request.isShadow ? 1 : 0,
          Date.now(),
        );

        if (diverged) {
          divergenceStmt.run(
            request.sessionId ?? null,
            request.taskCategory ?? '',
            request.recommendedModel,
            request.model,
            request.outcome ?? 'success',
            quality,
          );
        }
      }

      return trajectoryId;
    });

    const trajectoryId = recordAll();

    return { trajectoryId, quality, divergence: diverged };
  }

  /**
   * Full background learning cycle (ADR-003 Part 3):
   * tick() → extract patterns → register as router intents → persist
   */
  private backgroundLearningCycle(): void {
    if (!this.sonaEngine) return;
    try {
      this.sonaEngine.tick();

      // Extract patterns and register them (ADR-003 Part 7)
      if (this.patternRegistrar) {
        const stats = JSON.parse(this.sonaEngine.getStats()) as Record<string, unknown>;
        const patterns = (stats.patterns as LearnedPattern[] | undefined) ?? [];
        if (patterns.length > 0) {
          this.patternRegistrar.registerPatterns(patterns);
        }
      }

      // Persist EWC state (ADR-003 Part 6: periodic persistence)
      this.persistEwcState();
    } catch {
      // Non-fatal: background learning failure doesn't affect request handling
    }
  }

  /** Persist EWC state to ewc_state table (ADR-003). */
  private persistEwcState(): void {
    if (!this.sonaEngine) return;
    try {
      const stats = JSON.parse(this.sonaEngine.getStats()) as Record<string, unknown>;
      this.harnessDb.db.prepare(`
        UPDATE ewc_state SET task_count = ?, last_consolidated = CAST(strftime('%s', 'now') AS INTEGER) WHERE id = 1
      `).run(stats.trajectoryCount ?? this.trajectoryCount);
    } catch {
      // Non-fatal
    }
  }

  isSonaAvailable(): boolean {
    return this.sonaEngine !== null;
  }

  getSonaEngine(): SonaEngineLike | null {
    return this.sonaEngine;
  }

  getSonaStats(): Record<string, unknown> | null {
    if (!this.sonaEngine) return null;
    try {
      return JSON.parse(this.sonaEngine.getStats()) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  forceLearn(): void {
    this.sonaEngine?.forceLearn();
  }

  dispose(): void {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
    if (this.sonaEngine) {
      // ADR-003 shutdown steps: 1. forceLearn, 2. flush, 3. persist
      try { this.sonaEngine.forceLearn(); } catch { /* best-effort */ }
      try { (this.sonaEngine as { flush?: () => void }).flush?.(); } catch { /* best-effort */ }
      try { this.persistEwcState(); } catch { /* best-effort */ }
      try { this.persistPatterns(); } catch { /* best-effort */ }
    }
  }

  /** Persist current SONA patterns to sona_patterns table on shutdown. */
  private persistPatterns(): void {
    if (!this.sonaEngine) return;
    const stats = JSON.parse(this.sonaEngine.getStats()) as Record<string, unknown>;
    const patterns = (stats.patterns as Array<{ patternId: number; centroid: number[]; confidence: number; successCount?: number; label?: string }> | undefined) ?? [];
    if (patterns.length === 0) return;

    const upsertStmt = this.harnessDb.db.prepare(`
      INSERT INTO sona_patterns (pattern_id, centroid, confidence, success_count, label, last_updated)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(pattern_id) DO UPDATE SET
        centroid = excluded.centroid,
        confidence = excluded.confidence,
        success_count = excluded.success_count,
        label = COALESCE(excluded.label, sona_patterns.label),
        last_updated = excluded.last_updated
    `);
    const now = Math.floor(Date.now() / 1000);
    for (const p of patterns) {
      const centroidBlob = Buffer.from(new Float32Array(p.centroid).buffer);
      upsertStmt.run(p.patternId, centroidBlob, p.confidence, p.successCount ?? 0, p.label ?? null, now);
    }
  }
}

/**
 * Compute quality score from task outcome (ADR-003).
 * quality = clamp(0, 1,
 *   findings_weight × min(1, findings_count / 3)
 *   + depth_weight × (lines_analyzed / total_lines)
 *   + severity_weight × has_high_severity
 * )
 */
function computeQuality(request: LearnRequest): number {
  const findingsScore = Math.min(1.0, (request.findingsCount ?? 0) / 3);
  // ADR-003: depth = 0 when totalLines is not provided (not 0.5)
  const depthScore = (request.totalLines && request.totalLines > 0)
    ? Math.min(1.0, (request.linesAnalyzed ?? 0) / request.totalLines)
    : 0;
  const severityScore = request.hasHighSeverity ? 1.0 : 0.0;

  const raw = FINDINGS_WEIGHT * findingsScore
    + DEPTH_WEIGHT * depthScore
    + SEVERITY_WEIGHT * severityScore;

  return Math.max(0, Math.min(1, raw));
}

export { computeQuality };
