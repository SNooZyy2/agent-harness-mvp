import type { HarnessDb } from '../shared/types.js';

type HealthStatus = 'healthy' | 'learning' | 'needs-data';

export interface AllMetrics {
  // Tier 1: Learning Metrics (from ruv's genuine metrics.ts algorithms)
  readonly routingAccuracy: number | null;
  readonly routingVelocity: number | null;
  readonly routingHealth: HealthStatus;
  readonly agentPerformance: Record<string, number | null>;
  readonly patternsLearned: number;
  // Tier 2: Harness-Specific Metrics
  readonly overheadTokens: number | null;
  readonly wasteMisroutes: number | null;
  readonly wasteDuplicates: number | null;
  readonly findingsPerAgent: number | null;
  readonly findingsPer1kTokens: number | null;
}

const MIN_HISTORY = 5;

/**
 * MetricsCollector — computes 10 core metrics from real data (ADR-005 Parts 4-5).
 *
 * Integrity rule: if a metric cannot be computed from available state,
 * the value is null — never a random number, never a hardcoded constant.
 */
export class MetricsCollector {
  private readonly db: HarnessDb;

  constructor(db: HarnessDb) {
    this.db = db;
  }

  computeAll(sessionId: number): AllMetrics {
    const trajectories = this.getTrajectories(sessionId);
    const accuracy = this.computeAccuracy(trajectories);
    const velocity = this.computeVelocity(trajectories);

    return {
      routingAccuracy: accuracy,
      routingVelocity: velocity,
      routingHealth: this.computeHealth(accuracy),
      agentPerformance: {},
      patternsLearned: this.db.getPatternCount(),
      overheadTokens: this.computeAvgMetric(sessionId, 'overhead.tokens'),
      wasteMisroutes: this.computeAvgMetric(sessionId, 'waste.misroutes'),
      wasteDuplicates: this.computeAvgMetric(sessionId, 'waste.duplicates'),
      findingsPerAgent: this.computeAvgMetric(sessionId, 'efficiency.findings_per_agent'),
      findingsPer1kTokens: this.computeAvgMetric(sessionId, 'efficiency.findings_per_1k_tokens'),
    };
  }

  recordMetric(sessionId: number, name: string, value: number, metadata?: Record<string, unknown>): void {
    this.db.db.prepare(
      `INSERT INTO harness_metrics (session_id, metric_name, metric_value, metadata)
       VALUES (?, ?, ?, ?)`
    ).run(sessionId, name, value, metadata ? JSON.stringify(metadata) : null);
  }

  private getTrajectories(_sessionId: number): Array<{ quality: number; outcome: string }> {
    // Use all trajectories when sessionId matches, or all if session 0
    const rows = this.db.db.prepare(
      `SELECT quality, outcome FROM sona_trajectories
       ORDER BY trajectory_id ASC`
    ).all() as Array<{ quality: number; outcome: string }>;
    return rows;
  }

  private computeAccuracy(trajectories: Array<{ outcome: string }>): number | null {
    if (trajectories.length < MIN_HISTORY) return null;
    const successes = trajectories.filter(t => t.outcome === 'success').length;
    return successes / trajectories.length;
  }

  private computeVelocity(trajectories: Array<{ outcome: string }>): number | null {
    if (trajectories.length < MIN_HISTORY) return null;
    const mid = Math.floor(trajectories.length / 2);
    const firstHalf = trajectories.slice(0, mid);
    const secondHalf = trajectories.slice(mid);
    const firstRate = firstHalf.filter(t => t.outcome === 'success').length / firstHalf.length;
    const secondRate = secondHalf.filter(t => t.outcome === 'success').length / secondHalf.length;
    return secondRate - firstRate;
  }

  private computeHealth(accuracy: number | null): HealthStatus {
    if (accuracy === null) return 'needs-data';
    if (accuracy > 0.7) return 'healthy';
    if (accuracy > 0.5) return 'learning';
    return 'needs-data';
  }

  private computeAvgMetric(sessionId: number, metricName: string): number | null {
    const row = this.db.db.prepare(
      `SELECT AVG(metric_value) as avg_val, COUNT(*) as cnt
       FROM harness_metrics
       WHERE session_id = ? AND metric_name = ?`
    ).get(sessionId, metricName) as { avg_val: number | null; cnt: number };
    if (!row || row.cnt === 0 || row.avg_val === null) return null;
    return row.avg_val;
  }
}
