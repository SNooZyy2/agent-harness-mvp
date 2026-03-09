import type { LearnRequest, LearnResponse, HarnessDb } from '../shared/types.js';
import { NativeAccelerator } from '../sidecar/native-accelerator.js';

/**
 * TrajectoryRecorder — records task outcomes as SONA trajectories (ADR-003).
 *
 * When native @ruvector/sona is available:
 *   1. beginTrajectory with hash embedding of task description
 *   2. endTrajectory with computed quality score
 *   3. Periodically tick() for background K-means++ pattern extraction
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

export class TrajectoryRecorder {
  private sonaEngine: SonaEngineLike | null = null;
  private readonly harnessDb: HarnessDb;
  private readonly accelerator: NativeAccelerator;
  private trajectoryCount = 0;
  private tickInterval: ReturnType<typeof setInterval> | null = null;

  constructor(accelerator: NativeAccelerator, harnessDb: HarnessDb) {
    this.accelerator = accelerator;
    this.harnessDb = harnessDb;
    this.initSona();
  }

  private initSona(): void {
    const sonaMod = this.accelerator.getNativeModule<{
      SonaEngine: new (dims: number) => SonaEngineLike;
    }>('sona');

    if (sonaMod?.SonaEngine) {
      try {
        this.sonaEngine = new sonaMod.SonaEngine(384);
        // Tick every 5 minutes for background learning (ADR-003: override native 1h default)
        this.tickInterval = setInterval(() => this.sonaEngine?.tick(), 5 * 60 * 1000);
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
    this.trajectoryCount++;
    if (this.sonaEngine && this.trajectoryCount % 10 === 0) {
      try { this.sonaEngine.tick(); } catch { /* non-fatal */ }
    }

    // Record to harness.db
    const stmt = this.harnessDb.db.prepare(`
      INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome, duration_ms)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      request.sessionId ?? null,
      request.taskDescription,
      request.model,
      quality,
      request.outcome ?? 'success',
      request.durationMs ?? null,
    );
    const trajectoryId = Number(result.lastInsertRowid);

    // Record routing decision for divergence tracking (ADR-004)
    if (request.recommendedModel) {
      this.harnessDb.db.prepare(`
        INSERT INTO routing_decisions (trajectory_id, session_id, recommended_model, actual_model, confidence, basis, diverged)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        trajectoryId,
        request.sessionId ?? null,
        request.recommendedModel,
        request.model,
        0.5,
        'post-task',
        diverged ? 1 : 0,
      );

      // Record divergence if applicable
      if (diverged) {
        this.harnessDb.db.prepare(`
          INSERT INTO routing_divergences (session_id, recommended_model, actual_model, outcome, quality)
          VALUES (?, ?, ?, ?, ?)
        `).run(
          request.sessionId ?? null,
          request.recommendedModel,
          request.model,
          request.outcome ?? 'success',
          quality,
        );
      }
    }

    return { trajectoryId, quality, divergence: diverged };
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
      try { this.sonaEngine.forceLearn(); } catch { /* best-effort */ }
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
  const depthScore = (request.totalLines && request.totalLines > 0)
    ? Math.min(1.0, (request.linesAnalyzed ?? 0) / request.totalLines)
    : 0.5; // default depth when not provided
  const severityScore = request.hasHighSeverity ? 1.0 : 0.0;

  // Outcome modifier
  let outcomeModifier = 1.0;
  if (request.outcome === 'failure') outcomeModifier = 0.2;
  else if (request.outcome === 'partial') outcomeModifier = 0.6;
  else if (request.outcome === 'escalated') outcomeModifier = 0.4;

  const raw = (FINDINGS_WEIGHT * findingsScore
    + DEPTH_WEIGHT * depthScore
    + SEVERITY_WEIGHT * severityScore) * outcomeModifier;

  return Math.max(0, Math.min(1, Math.round(raw * 1000) / 1000));
}

/**
 * Generate activation vector for SONA trajectory from task description.
 * Simple hash-based embedding (same approach as router's hashEmbed).
 * Returns plain number[] since SonaEngine expects that.
 */
function hashActivations(text: string): number[] {
  const dims = 384;
  const vec = new Array<number>(dims).fill(0);
  const normalized = text.toLowerCase().trim();

  for (let i = 0; i < normalized.length; i++) {
    let hash = 2166136261;
    const end = Math.min(i + 5, normalized.length);
    for (let j = i; j < end; j++) {
      hash ^= normalized.charCodeAt(j);
      hash = Math.imul(hash, 16777619);
    }
    const idx = Math.abs(hash) % dims;
    vec[idx]! += 1.0;
  }

  // L2 normalize
  let norm = 0;
  for (let i = 0; i < dims; i++) norm += vec[i]! * vec[i]!;
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < dims; i++) vec[i]! /= norm;
  }

  return vec;
}

export { computeQuality };
