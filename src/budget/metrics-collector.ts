import type { HarnessDb } from '../shared/types.js';

/**
 * MetricsCollector — computes and stores 10 core metrics (ADR-005).
 *
 * Tier 1 (learning): routing.accuracy, routing.velocity, routing.health,
 *   agents.performance, patterns.learned
 * Tier 2 (harness): overhead.tokens, waste.misroutes, waste.duplicates,
 *   efficiency.findings_per_agent, efficiency.findings_per_1k_tokens
 *
 * Integrity rule: all metrics return null when data is insufficient. Never fabricate.
 */

const MIN_DECISIONS_FOR_ACCURACY = 5;
const MIN_DECISIONS_FOR_AGENT = 10;

export interface LearningMetrics {
  readonly accuracy: number | null;
  readonly velocity: number | null;
  readonly health: 'healthy' | 'learning' | 'needs-data';
  readonly agentPerformance: Record<string, number | null>;
  readonly patternsLearned: number;
}

export interface HarnessMetrics {
  readonly overheadTokens: number | null;
  readonly wasteMisroutes: number | null;
  readonly wasteDuplicates: number | null;
  readonly findingsPerAgent: number | null;
  readonly findingsPer1kTokens: number | null;
}

export interface CoreMetrics {
  readonly learning: LearningMetrics;
  readonly harness: HarnessMetrics;
}

export class MetricsCollector {
  private readonly db: HarnessDb;

  constructor(db: HarnessDb) {
    this.db = db;
  }

  /** Record a single metric to harness_metrics table. Null values stored as null. */
  recordMetric(sessionId: number | null, name: string, value: number | null, metadata?: Record<string, unknown>): void {
    this.db.db.prepare(
      'INSERT INTO harness_metrics (session_id, metric_name, metric_value, metadata) VALUES (?, ?, ?, ?)'
    ).run(sessionId, name, value, metadata ? JSON.stringify(metadata) : null);
  }

  /** Compute Tier 1 learning metrics from routing_decisions and sona_patterns. */
  computeLearningMetrics(sessionId?: number): LearningMetrics {
    const decisions = this.getDecisions(sessionId);

    const accuracy = this.computeAccuracy(decisions);
    const velocity = this.computeVelocity(decisions);
    const health = accuracy === null ? 'needs-data'
      : accuracy > 0.7 ? 'healthy'
      : accuracy > 0.5 ? 'learning'
      : 'needs-data';

    const agentPerformance = this.computeAgentPerformance(sessionId);
    const patternsLearned = this.db.getPatternCount();

    return { accuracy, velocity, health, agentPerformance, patternsLearned };
  }

  /** Compute Tier 2 harness-specific metrics. */
  computeHarnessMetrics(sessionId?: number): HarnessMetrics {
    return {
      overheadTokens: this.computeOverheadTokens(sessionId),
      wasteMisroutes: this.computeMisrouteRate(sessionId),
      wasteDuplicates: this.computeDuplicateRate(sessionId),
      findingsPerAgent: this.computeFindingsPerAgent(sessionId),
      findingsPer1kTokens: this.computeFindingsPer1kTokens(sessionId),
    };
  }

  /** Compute all 10 core metrics. */
  computeAll(sessionId?: number): CoreMetrics {
    return {
      learning: this.computeLearningMetrics(sessionId),
      harness: this.computeHarnessMetrics(sessionId),
    };
  }

  /** Compute and persist all metrics for a session summary. */
  recordSessionSummary(sessionId: number): void {
    const metrics = this.computeAll(sessionId);

    const record = this.db.db.transaction(() => {
      this.recordMetric(sessionId, 'routing.accuracy', metrics.learning.accuracy);
      this.recordMetric(sessionId, 'routing.velocity', metrics.learning.velocity);
      this.recordMetric(sessionId, 'routing.health', metrics.learning.health === 'healthy' ? 1 : metrics.learning.health === 'learning' ? 0.5 : 0);
      this.recordMetric(sessionId, 'patterns.learned', metrics.learning.patternsLearned);
      // overhead.tokens is NOT written here — individual values are already recorded
      // per-injection by the prompt builder (server.ts). computeOverheadTokens() SUMs
      // those rows on demand. Writing the SUM back would cause double-counting on re-query.
      this.recordMetric(sessionId, 'waste.misroutes', metrics.harness.wasteMisroutes);
      this.recordMetric(sessionId, 'waste.duplicates', metrics.harness.wasteDuplicates);
      this.recordMetric(sessionId, 'efficiency.findings_per_agent', metrics.harness.findingsPerAgent);
      this.recordMetric(sessionId, 'efficiency.findings_per_1k_tokens', metrics.harness.findingsPer1kTokens);

      for (const [agent, perf] of Object.entries(metrics.learning.agentPerformance)) {
        this.recordMetric(sessionId, `agents.performance.${agent}`, perf);
      }
    });
    record();
  }

  // --- Private computation methods ---

  private getDecisions(sessionId?: number): Array<{ diverged: number; actual_model: string }> {
    const sql = sessionId !== undefined
      ? 'SELECT diverged, actual_model FROM routing_decisions WHERE session_id = ? ORDER BY timestamp'
      : 'SELECT diverged, actual_model FROM routing_decisions ORDER BY timestamp';
    return sessionId !== undefined
      ? this.db.db.prepare(sql).all(sessionId) as Array<{ diverged: number; actual_model: string }>
      : this.db.db.prepare(sql).all() as Array<{ diverged: number; actual_model: string }>;
  }

  private computeAccuracy(decisions: Array<{ diverged: number }>): number | null {
    if (decisions.length < MIN_DECISIONS_FOR_ACCURACY) return null;
    const successful = decisions.filter(d => d.diverged === 0).length;
    return successful / decisions.length;
  }

  private computeVelocity(decisions: Array<{ diverged: number }>): number | null {
    if (decisions.length < MIN_DECISIONS_FOR_ACCURACY * 2) return null;
    const mid = Math.floor(decisions.length / 2);
    const firstHalf = decisions.slice(0, mid);
    const secondHalf = decisions.slice(mid);
    const firstRate = firstHalf.filter(d => d.diverged === 0).length / firstHalf.length;
    const secondRate = secondHalf.filter(d => d.diverged === 0).length / secondHalf.length;
    return secondRate - firstRate;
  }

  private computeAgentPerformance(sessionId?: number): Record<string, number | null> {
    // ADR-005: "Per-agent success rate" where agents = agent types (reader, mapper, etc.).
    // Single-agent-first (ADR-010) has no agent_type column; routing `basis` is the closest
    // proxy — it captures the routing decision type (e.g., 'hnsw:opus:architecture',
    // 'keyword:format', 'default', 'prior-override:refactor'). We group by basis to show
    // success rate per routing strategy, which maps to the intent of per-agent-type metrics.
    const sql = sessionId !== undefined
      ? 'SELECT basis, COUNT(*) as total, SUM(CASE WHEN diverged = 0 THEN 1 ELSE 0 END) as correct FROM routing_decisions WHERE session_id = ? GROUP BY basis'
      : 'SELECT basis, COUNT(*) as total, SUM(CASE WHEN diverged = 0 THEN 1 ELSE 0 END) as correct FROM routing_decisions GROUP BY basis';
    const rows = sessionId !== undefined
      ? this.db.db.prepare(sql).all(sessionId) as Array<{ basis: string; total: number; correct: number }>
      : this.db.db.prepare(sql).all() as Array<{ basis: string; total: number; correct: number }>;

    const result: Record<string, number | null> = {};
    for (const row of rows) {
      result[row.basis] = row.total >= MIN_DECISIONS_FOR_AGENT
        ? row.correct / row.total
        : null;
    }
    return result;
  }

  private computeOverheadTokens(sessionId?: number): number | null {
    const sql = sessionId !== undefined
      ? "SELECT SUM(metric_value) as total FROM harness_metrics WHERE metric_name = 'overhead.tokens' AND session_id = ?"
      : "SELECT SUM(metric_value) as total FROM harness_metrics WHERE metric_name = 'overhead.tokens'";
    const row = sessionId !== undefined
      ? this.db.db.prepare(sql).get(sessionId) as { total: number | null } | undefined
      : this.db.db.prepare(sql).get() as { total: number | null } | undefined;
    return row?.total ?? null;
  }

  private computeMisrouteRate(sessionId?: number): number | null {
    const sql = sessionId !== undefined
      ? 'SELECT COUNT(*) as total, SUM(CASE WHEN recommended_model != actual_model THEN 1 ELSE 0 END) as misroutes FROM routing_divergences WHERE session_id = ?'
      : 'SELECT COUNT(*) as total, SUM(CASE WHEN recommended_model != actual_model THEN 1 ELSE 0 END) as misroutes FROM routing_divergences';
    const row = sessionId !== undefined
      ? this.db.db.prepare(sql).get(sessionId) as { total: number; misroutes: number }
      : this.db.db.prepare(sql).get() as { total: number; misroutes: number };
    if (!row || row.total === 0) return null;
    return row.misroutes / row.total;
  }

  private computeDuplicateRate(sessionId?: number): number | null {
    // ADR-005: waste.duplicates = "File read when already read at >= depth."
    // Uses file_access_log (ADR-002 Part 4) to find duplicate reads of the same file
    // within a session. A file read is "duplicate" if the same file_path was already
    // read earlier in the session. Ratio = duplicate reads / total reads.
    // Note: file_access_log.session_id is TEXT; cast sessionId to string for matching.
    const sid = sessionId !== undefined ? String(sessionId) : undefined;
    const totalSql = sid !== undefined
      ? "SELECT COUNT(*) as cnt FROM file_access_log WHERE access_type = 'read' AND session_id = ?"
      : "SELECT COUNT(*) as cnt FROM file_access_log WHERE access_type = 'read'";
    const dupSql = sid !== undefined
      ? `SELECT COUNT(*) as cnt FROM file_access_log a
         WHERE a.access_type = 'read' AND a.session_id = ?
         AND EXISTS (
           SELECT 1 FROM file_access_log b
           WHERE b.file_path = a.file_path AND b.access_type = 'read'
           AND b.session_id = a.session_id AND b.id < a.id
         )`
      : `SELECT COUNT(*) as cnt FROM file_access_log a
         WHERE a.access_type = 'read'
         AND EXISTS (
           SELECT 1 FROM file_access_log b
           WHERE b.file_path = a.file_path AND b.access_type = 'read'
           AND b.session_id = a.session_id AND b.id < a.id
         )`;
    const total = sid !== undefined
      ? (this.db.db.prepare(totalSql).get(sid) as { cnt: number }).cnt
      : (this.db.db.prepare(totalSql).get() as { cnt: number }).cnt;
    if (total === 0) return null;
    const dups = sid !== undefined
      ? (this.db.db.prepare(dupSql).get(sid) as { cnt: number }).cnt
      : (this.db.db.prepare(dupSql).get() as { cnt: number }).cnt;
    return dups / total;
  }

  private computeFindingsPerAgent(sessionId?: number): number | null {
    // ADR-005: COUNT(findings) / COUNT(dispatches).
    // The harness has no research.db connection, so we cannot count actual findings.
    // Proxy: count trajectories with outcome='success' as "positive findings" —
    // a successful task completion is the closest analog to a research finding
    // in the single-agent harness context.
    const dispatchSql = sessionId !== undefined
      ? 'SELECT COUNT(*) as dispatches FROM routing_decisions WHERE session_id = ?'
      : 'SELECT COUNT(*) as dispatches FROM routing_decisions';
    const dispatchRow = sessionId !== undefined
      ? this.db.db.prepare(dispatchSql).get(sessionId) as { dispatches: number }
      : this.db.db.prepare(dispatchSql).get() as { dispatches: number };
    if (!dispatchRow || dispatchRow.dispatches === 0) return null;
    const findingSql = sessionId !== undefined
      ? "SELECT COUNT(*) as cnt FROM sona_trajectories WHERE session_id = ? AND outcome = 'success'"
      : "SELECT COUNT(*) as cnt FROM sona_trajectories WHERE outcome = 'success'";
    const findingRow = sessionId !== undefined
      ? this.db.db.prepare(findingSql).get(sessionId) as { cnt: number }
      : this.db.db.prepare(findingSql).get() as { cnt: number };
    return findingRow.cnt / dispatchRow.dispatches;
  }

  private computeFindingsPer1kTokens(sessionId?: number): number | null {
    // ADR-005: COUNT(findings) / tokens × 1000.
    // No research.db — proxy: successful trajectories per 1k overhead tokens.
    // See computeFindingsPerAgent comment for proxy rationale.
    const overheadTokens = this.computeOverheadTokens(sessionId);
    if (overheadTokens === null || overheadTokens === 0) return null;
    const findingSql = sessionId !== undefined
      ? "SELECT COUNT(*) as cnt FROM sona_trajectories WHERE session_id = ? AND outcome = 'success'"
      : "SELECT COUNT(*) as cnt FROM sona_trajectories WHERE outcome = 'success'";
    const findingRow = sessionId !== undefined
      ? this.db.db.prepare(findingSql).get(sessionId) as { cnt: number }
      : this.db.db.prepare(findingSql).get() as { cnt: number };
    return (findingRow.cnt / overheadTokens) * 1000;
  }
}
