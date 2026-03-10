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

/** Alert triggered when a metric exceeds its ADR-005 threshold. */
export interface MetricAlert {
  readonly metric: string;
  readonly value: number | null;
  readonly threshold: string;
  readonly message: string;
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

  /**
   * Check all 10 core metrics against ADR-005 alert thresholds.
   * Returns alerts for any metric that exceeds its threshold.
   */
  checkAlerts(sessionId?: number): readonly MetricAlert[] {
    const metrics = this.computeAll(sessionId);
    const totalDecisions = this.getTotalDecisionCount(sessionId);
    const alerts: MetricAlert[] = [];

    // Tier 1: routing.accuracy — <0.5 after 20 dispatches
    if (totalDecisions >= 20 && metrics.learning.accuracy !== null && metrics.learning.accuracy < 0.5) {
      alerts.push({
        metric: 'routing.accuracy',
        value: metrics.learning.accuracy,
        threshold: '<0.5 after 20 dispatches',
        message: `Routing accuracy ${metrics.learning.accuracy.toFixed(2)} is below 0.5 threshold after ${totalDecisions} dispatches`,
      });
    }

    // Tier 1: routing.velocity — <0 after 50 dispatches
    if (totalDecisions >= 50 && metrics.learning.velocity !== null && metrics.learning.velocity < 0) {
      alerts.push({
        metric: 'routing.velocity',
        value: metrics.learning.velocity,
        threshold: '<0 after 50 dispatches',
        message: `Routing velocity ${metrics.learning.velocity.toFixed(3)} is negative after ${totalDecisions} dispatches — learning is regressing`,
      });
    }

    // Tier 1: routing.health — needs-data after 50+ dispatches
    if (totalDecisions >= 50 && metrics.learning.health === 'needs-data') {
      alerts.push({
        metric: 'routing.health',
        value: null,
        threshold: 'needs-data after 50+ dispatches',
        message: `Routing health is still 'needs-data' after ${totalDecisions} dispatches`,
      });
    }

    // Tier 1: agents.performance — any agent <0.3 after 10 runs
    for (const [agent, perf] of Object.entries(metrics.learning.agentPerformance)) {
      if (perf !== null && perf < 0.3) {
        alerts.push({
          metric: `agents.performance.${agent}`,
          value: perf,
          threshold: '<0.3 after 10 runs',
          message: `Agent '${agent}' performance ${perf.toFixed(2)} is below 0.3 threshold`,
        });
      }
    }

    // Tier 1: patterns.learned — 0 after 20 dispatches
    if (totalDecisions >= 20 && metrics.learning.patternsLearned === 0) {
      alerts.push({
        metric: 'patterns.learned',
        value: 0,
        threshold: '0 after 20 dispatches',
        message: `No patterns learned after ${totalDecisions} dispatches`,
      });
    }

    // Tier 2: overhead.tokens — >1000 (hard ceiling)
    if (metrics.harness.overheadTokens !== null && metrics.harness.overheadTokens > 1000) {
      alerts.push({
        metric: 'overhead.tokens',
        value: metrics.harness.overheadTokens,
        threshold: '>1000',
        message: `Overhead tokens ${metrics.harness.overheadTokens} exceeds 1000-token ceiling`,
      });
    }

    // Tier 2: waste.misroutes — >20% of dispatches
    if (metrics.harness.wasteMisroutes !== null && metrics.harness.wasteMisroutes > 0.2) {
      alerts.push({
        metric: 'waste.misroutes',
        value: metrics.harness.wasteMisroutes,
        threshold: '>0.2',
        message: `Misroute rate ${(metrics.harness.wasteMisroutes * 100).toFixed(1)}% exceeds 20% threshold`,
      });
    }

    // Tier 2: waste.duplicates — >10% of file reads
    if (metrics.harness.wasteDuplicates !== null && metrics.harness.wasteDuplicates > 0.1) {
      alerts.push({
        metric: 'waste.duplicates',
        value: metrics.harness.wasteDuplicates,
        threshold: '>0.1',
        message: `Duplicate read rate ${(metrics.harness.wasteDuplicates * 100).toFixed(1)}% exceeds 10% threshold`,
      });
    }

    // Tier 2: efficiency.findings_per_agent — <1.0
    if (metrics.harness.findingsPerAgent !== null && metrics.harness.findingsPerAgent < 1.0) {
      alerts.push({
        metric: 'efficiency.findings_per_agent',
        value: metrics.harness.findingsPerAgent,
        threshold: '<1.0',
        message: `Findings per agent ${metrics.harness.findingsPerAgent.toFixed(2)} is below 1.0 threshold`,
      });
    }

    // Tier 2: efficiency.findings_per_1k_tokens — declining trend over 5 sessions
    // Check if the metric has declined across the last 5 recorded sessions.
    const trend = this.computeEfficiencyTrend(sessionId);
    if (trend !== null && trend < 0) {
      alerts.push({
        metric: 'efficiency.findings_per_1k_tokens',
        value: metrics.harness.findingsPer1kTokens,
        threshold: 'declining trend over 5 sessions',
        message: `Findings per 1k tokens has a declining trend (slope=${trend.toFixed(4)}) over recent sessions`,
      });
    }

    return alerts;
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

  private getTotalDecisionCount(sessionId?: number): number {
    const sql = sessionId !== undefined
      ? 'SELECT COUNT(*) as cnt FROM routing_decisions WHERE session_id = ?'
      : 'SELECT COUNT(*) as cnt FROM routing_decisions';
    const row = sessionId !== undefined
      ? this.db.db.prepare(sql).get(sessionId) as { cnt: number }
      : this.db.db.prepare(sql).get() as { cnt: number };
    return row.cnt;
  }

  /**
   * Compute trend (simple linear slope) of findings_per_1k_tokens over the last 5 sessions.
   * Returns negative slope if declining, null if insufficient data.
   */
  private computeEfficiencyTrend(sessionId?: number): number | null {
    const sql = sessionId !== undefined
      ? `SELECT metric_value FROM harness_metrics
         WHERE metric_name = 'efficiency.findings_per_1k_tokens' AND metric_value IS NOT NULL AND session_id = ?
         ORDER BY id DESC LIMIT 5`
      : `SELECT metric_value FROM harness_metrics
         WHERE metric_name = 'efficiency.findings_per_1k_tokens' AND metric_value IS NOT NULL
         ORDER BY id DESC LIMIT 5`;
    const rows = sessionId !== undefined
      ? this.db.db.prepare(sql).all(sessionId) as Array<{ metric_value: number }>
      : this.db.db.prepare(sql).all() as Array<{ metric_value: number }>;
    if (rows.length < 5) return null;
    // Rows are newest-first; reverse for chronological order
    const values = rows.map(r => r.metric_value).reverse();
    // Simple linear regression slope: sum((x - x_mean)(y - y_mean)) / sum((x - x_mean)^2)
    const n = values.length;
    const xMean = (n - 1) / 2;
    const yMean = values.reduce((s, v) => s + v, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      const dx = i - xMean;
      num += dx * (values[i] - yMean);
      den += dx * dx;
    }
    return den === 0 ? null : num / den;
  }

  private getDecisions(sessionId?: number): Array<{ success: number; actual_model: string }> {
    // ADR-005: accuracy uses actual success (trajectory outcome), not diverged==0.
    // Join routing_decisions to sona_trajectories to get outcome field.
    const sql = sessionId !== undefined
      ? `SELECT rd.actual_model,
           CASE WHEN st.outcome = 'success' THEN 1 ELSE 0 END as success
         FROM routing_decisions rd
         LEFT JOIN sona_trajectories st ON rd.trajectory_id = st.id
         WHERE rd.session_id = ? ORDER BY rd.timestamp`
      : `SELECT rd.actual_model,
           CASE WHEN st.outcome = 'success' THEN 1 ELSE 0 END as success
         FROM routing_decisions rd
         LEFT JOIN sona_trajectories st ON rd.trajectory_id = st.id
         ORDER BY rd.timestamp`;
    return sessionId !== undefined
      ? this.db.db.prepare(sql).all(sessionId) as Array<{ success: number; actual_model: string }>
      : this.db.db.prepare(sql).all() as Array<{ success: number; actual_model: string }>;
  }

  private computeAccuracy(decisions: Array<{ success: number }>): number | null {
    if (decisions.length < MIN_DECISIONS_FOR_ACCURACY) return null;
    const successful = decisions.filter(d => d.success === 1).length;
    return successful / decisions.length;
  }

  private computeVelocity(decisions: Array<{ success: number }>): number | null {
    if (decisions.length < MIN_DECISIONS_FOR_ACCURACY * 2) return null;
    const mid = Math.floor(decisions.length / 2);
    const firstHalf = decisions.slice(0, mid);
    const secondHalf = decisions.slice(mid);
    const firstRate = firstHalf.filter(d => d.success === 1).length / firstHalf.length;
    const secondRate = secondHalf.filter(d => d.success === 1).length / secondHalf.length;
    return secondRate - firstRate;
  }

  private computeAgentPerformance(sessionId?: number): Record<string, number | null> {
    // ADR-005: "Per-agent success rate" where agents = agent types (reader, mapper, etc.).
    // Single-agent-first (ADR-010) has no agent_type column; routing `basis` is the closest
    // proxy — it captures the routing decision type (e.g., 'hnsw:opus:architecture',
    // 'keyword:format', 'default', 'prior-override:refactor'). We group by basis to show
    // success rate per routing strategy, which maps to the intent of per-agent-type metrics.
    // ADR-005: per-agent success uses trajectory outcome, not diverged==0.
    const sql = sessionId !== undefined
      ? `SELECT rd.basis, COUNT(*) as total,
           SUM(CASE WHEN st.outcome = 'success' THEN 1 ELSE 0 END) as correct
         FROM routing_decisions rd
         LEFT JOIN sona_trajectories st ON rd.trajectory_id = st.id
         WHERE rd.session_id = ? GROUP BY rd.basis`
      : `SELECT rd.basis, COUNT(*) as total,
           SUM(CASE WHEN st.outcome = 'success' THEN 1 ELSE 0 END) as correct
         FROM routing_decisions rd
         LEFT JOIN sona_trajectories st ON rd.trajectory_id = st.id
         GROUP BY rd.basis`;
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
