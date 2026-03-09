import type { HarnessDb } from '../shared/types.js';

interface QuarantineResult {
  readonly deletedTrajectories: number;
  readonly deletedDivergences: number;
  readonly deletedMetrics: number;
}

/**
 * SessionIsolator — QUARANTINE + atomic DELETE (ADR-007 Part 8).
 *
 * Atomically removes all data for a quarantined session. Prevents
 * bad sessions from corrupting learning state.
 */
export class SessionIsolator {
  private readonly db: HarnessDb;

  constructor(db: HarnessDb) {
    this.db = db;
  }

  quarantine(sessionId: number): QuarantineResult {
    const txn = this.db.db.transaction(() => {
      const trajResult = this.db.db.prepare(
        'DELETE FROM sona_trajectories WHERE session_id = ?'
      ).run(sessionId);

      const divResult = this.db.db.prepare(
        'DELETE FROM routing_divergences WHERE session_id = ?'
      ).run(sessionId);

      const metricResult = this.db.db.prepare(
        'DELETE FROM harness_metrics WHERE session_id = ?'
      ).run(sessionId);

      return {
        deletedTrajectories: trajResult.changes,
        deletedDivergences: divResult.changes,
        deletedMetrics: metricResult.changes,
      };
    });

    return txn();
  }
}
