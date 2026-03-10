import type { SonaEngineLike, HarnessDb } from '../shared/types.js';

/**
 * Session Trajectory Buffer (ADR-007 Part 3, Layer 2).
 *
 * Buffers trajectories per-session in memory. Only submits to SONA
 * when session-level quality >= threshold (default 0.5).
 * Enables quarantine: discard pending trajectories for bad sessions.
 * Quarantine also writes to DB per ADR-007 Layer 1 spec.
 */

interface BufferedTrajectory {
  readonly activations: number[];
  readonly quality: number;
}

const DEFAULT_QUALITY_THRESHOLD = 0.5;

export class SessionTrajectoryBuffer {
  private readonly buffers = new Map<string, BufferedTrajectory[]>();
  private readonly qualityThreshold: number;
  private harnessDb: HarnessDb | null;

  constructor(qualityThreshold = DEFAULT_QUALITY_THRESHOLD, harnessDb: HarnessDb | null = null) {
    this.qualityThreshold = qualityThreshold;
    this.harnessDb = harnessDb;
  }

  /** Set the DB reference for DB-level quarantine (ADR-007 Layer 1). */
  setDb(db: HarnessDb): void {
    this.harnessDb = db;
  }

  /** Buffer a trajectory for later submission. */
  record(sessionId: string, activations: number[], quality: number): void {
    if (!this.buffers.has(sessionId)) {
      this.buffers.set(sessionId, []);
    }
    this.buffers.get(sessionId)!.push({ activations, quality });
  }

  /**
   * Flush a session's trajectories to SONA if quality >= threshold.
   * Returns the number of trajectories submitted.
   */
  flush(sessionId: string, sona: SonaEngineLike): number {
    const trajectories = this.buffers.get(sessionId) ?? [];
    if (trajectories.length === 0) {
      this.buffers.delete(sessionId);
      return 0;
    }

    const avgQuality = trajectories.reduce((s, t) => s + t.quality, 0) / trajectories.length;

    let submitted = 0;
    if (avgQuality >= this.qualityThreshold) {
      for (const t of trajectories) {
        try {
          const trajId = sona.beginTrajectory(t.activations);
          sona.endTrajectory(trajId, t.quality);
          submitted++;
        } catch {
          // Individual trajectory failure is non-fatal
        }
      }
    }

    this.buffers.delete(sessionId);
    return submitted;
  }

  /**
   * Quarantine a session: discard all pending trajectories (Layer 2)
   * and write quarantine status to DB (Layer 1, ADR-007 Part 3).
   *
   * DB-level quarantine: DELETE session's trajectories and routing decisions,
   * then record a quarantine event in harness_metrics.
   */
  quarantine(sessionId: string): number {
    const count = this.buffers.get(sessionId)?.length ?? 0;
    this.buffers.delete(sessionId);

    // ADR-007 Layer 1: DB-level quarantine — atomically remove session data
    if (this.harnessDb) {
      try {
        const deleteTrajectories = this.harnessDb.db.prepare(
          'DELETE FROM sona_trajectories WHERE session_id = ?'
        );
        const deleteDecisions = this.harnessDb.db.prepare(
          'DELETE FROM routing_decisions WHERE session_id = ?'
        );
        const deleteDivergences = this.harnessDb.db.prepare(
          'DELETE FROM routing_divergences WHERE session_id = ?'
        );
        const recordQuarantine = this.harnessDb.db.prepare(
          `INSERT INTO harness_metrics (session_id, metric_name, metric_value, metadata)
           VALUES (?, 'session_quarantined', 1, ?)`
        );

        const updateSessionStatus = this.harnessDb.db.prepare(
          "UPDATE sessions SET status = 'QUARANTINED' WHERE session_id = ?"
        );

        this.harnessDb.db.transaction(() => {
          updateSessionStatus.run(sessionId);
          deleteTrajectories.run(sessionId);
          deleteDecisions.run(sessionId);
          deleteDivergences.run(sessionId);
          recordQuarantine.run(
            sessionId,
            JSON.stringify({ discarded_buffer_count: count, timestamp: Date.now() })
          );
        })();
      } catch {
        // DB quarantine failure is non-fatal — in-memory discard already done
      }
    }

    return count;
  }

  /** Get the number of buffered trajectories for a session. */
  getBufferedCount(sessionId: string): number {
    return this.buffers.get(sessionId)?.length ?? 0;
  }

  /** Get all active session IDs. */
  getActiveSessions(): ReadonlyArray<string> {
    return [...this.buffers.keys()];
  }
}
