import type { HarnessDb } from '../shared/types.js';

/**
 * Performance Reporter — aggregates metrics across sessions (ADR-008 Phase 3).
 *
 * Computes: token savings, routing accuracy, learning velocity, session stability.
 * Returns structured data (not files) for programmatic consumption.
 */

/** Baseline token estimate per session (ADR-005 hard ceiling). */
const BASELINE_TOKENS_PER_SESSION = 1000;
const MIN_DECISIONS_FOR_VELOCITY = 10;

export interface SessionStability {
  readonly totalSessions: number;
  readonly belowLevel3Count: number;
  readonly belowLevel3Pct: number;
}

export interface PerformanceReport {
  readonly tokenSavings: number | null;
  readonly routingAccuracy: number | null;
  readonly learningVelocity: number | null;
  readonly sessionStability: SessionStability | null;
  readonly totalDecisions: number;
  readonly generatedAt: string;
}

export class PerformanceReporter {
  private readonly db: HarnessDb;

  constructor(db: HarnessDb) {
    this.db = db;
  }

  /** Generate a full performance report across all sessions. */
  generateReport(): PerformanceReport {
    return {
      tokenSavings: this.computeTokenSavings(),
      routingAccuracy: this.computeRoutingAccuracy(),
      learningVelocity: this.computeLearningVelocity(),
      sessionStability: this.computeSessionStability(),
      totalDecisions: this.getTotalDecisionCount(),
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Token savings: compare actual overhead tokens vs baseline estimate.
   * Savings = (baseline_total - actual_total) / baseline_total.
   */
  private computeTokenSavings(): number | null {
    const row = this.db.db.prepare(
      "SELECT SUM(metric_value) as total, COUNT(DISTINCT session_id) as sessions FROM harness_metrics WHERE metric_name = 'overhead.tokens' AND metric_value IS NOT NULL"
    ).get() as { total: number | null; sessions: number };

    if (!row || row.total === null || row.sessions === 0) return null;

    const baselineTotal = row.sessions * BASELINE_TOKENS_PER_SESSION;
    return (baselineTotal - row.total) / baselineTotal;
  }

  /**
   * Overall routing accuracy from trajectory outcomes.
   */
  private computeRoutingAccuracy(): number | null {
    const row = this.db.db.prepare(
      `SELECT COUNT(*) as total,
         SUM(CASE WHEN st.outcome = 'success' THEN 1 ELSE 0 END) as successes
       FROM routing_decisions rd
       LEFT JOIN sona_trajectories st ON rd.trajectory_id = st.id`
    ).get() as { total: number; successes: number };

    if (!row || row.total === 0) return null;
    return row.successes / row.total;
  }

  /**
   * Learning velocity: rate of accuracy improvement over time.
   * Split decisions chronologically into halves and compute improvement.
   */
  private computeLearningVelocity(): number | null {
    const rows = this.db.db.prepare(
      `SELECT CASE WHEN st.outcome = 'success' THEN 1 ELSE 0 END as success
       FROM routing_decisions rd
       LEFT JOIN sona_trajectories st ON rd.trajectory_id = st.id
       ORDER BY rd.timestamp`
    ).all() as Array<{ success: number }>;

    if (rows.length < MIN_DECISIONS_FOR_VELOCITY) return null;

    const mid = Math.floor(rows.length / 2);
    const firstHalf = rows.slice(0, mid);
    const secondHalf = rows.slice(mid);
    const firstRate = firstHalf.filter(r => r.success === 1).length / firstHalf.length;
    const secondRate = secondHalf.filter(r => r.success === 1).length / secondHalf.length;
    return secondRate - firstRate;
  }

  /**
   * Session stability: percentage of sessions with degradation below Level 3.
   * Uses degradation.level metrics recorded per session.
   */
  private computeSessionStability(): SessionStability | null {
    const rows = this.db.db.prepare(
      "SELECT session_id, MIN(metric_value) AS metric_value FROM harness_metrics WHERE metric_name = 'degradation.level' AND metric_value IS NOT NULL GROUP BY session_id"
    ).all() as Array<{ session_id: number; metric_value: number }>;

    if (rows.length === 0) return null;

    const belowLevel3 = rows.filter(r => r.metric_value < 3).length;
    return {
      totalSessions: rows.length,
      belowLevel3Count: belowLevel3,
      belowLevel3Pct: belowLevel3 / rows.length,
    };
  }

  private getTotalDecisionCount(): number {
    const row = this.db.db.prepare(
      'SELECT COUNT(*) as cnt FROM routing_decisions'
    ).get() as { cnt: number };
    return row.cnt;
  }
}
