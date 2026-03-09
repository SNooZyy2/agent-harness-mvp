import type { HarnessDb } from '../shared/types.js';

interface TrajectoryInput {
  readonly sessionId: number;
  readonly taskDescription: string;
  readonly model: string;
  readonly quality: number;
  readonly outcome: string;
}

interface DivergenceInput {
  readonly sessionId: number;
  readonly taskCategory: string;
  readonly recommendedModel: string;
  readonly actualModel: string;
  readonly outcome: string;
}

/**
 * DbWriteDedup — Layer 3 idempotency for database writes (ADR-004 Part 8).
 *
 * - State tables (metadata, ewc_state): UPSERT semantics
 * - Log tables (routing_divergences): append freely (dedup at layers 1-2)
 * - Learning signals (sona_trajectories): application-level dedup by
 *   (session_id, task_description, outcome) to prevent double-fire corruption
 */
export class DbWriteDedup {
  private readonly db: HarnessDb;
  private duplicateCount = 0;

  constructor(db: HarnessDb) {
    this.db = db;
  }

  /**
   * Insert trajectory only if no matching (session_id, task_description, outcome) exists.
   * Returns trajectory_id or null if duplicate.
   */
  insertTrajectoryIfNew(input: TrajectoryInput): number | null {
    const existing = this.db.db.prepare(
      `SELECT trajectory_id FROM sona_trajectories
       WHERE session_id = ? AND task_description = ? AND outcome = ?
       LIMIT 1`
    ).get(input.sessionId, input.taskDescription, input.outcome) as { trajectory_id: number } | undefined;

    if (existing) {
      this.duplicateCount++;
      return null;
    }

    const result = this.db.db.prepare(
      `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
       VALUES (?, ?, ?, ?, ?)`
    ).run(input.sessionId, input.taskDescription, input.model, input.quality, input.outcome);

    return Number(result.lastInsertRowid);
  }

  /** Append divergence record (log table — no dedup at DB level). */
  upsertDivergence(input: DivergenceInput): void {
    this.db.db.prepare(
      `INSERT INTO routing_divergences (session_id, task_category, recommended_model, actual_model, outcome)
       VALUES (?, ?, ?, ?, ?)`
    ).run(input.sessionId, input.taskCategory, input.recommendedModel, input.actualModel, input.outcome);
  }

  /** UPSERT key-value pair into metadata table. */
  upsertMetadata(key: string, value: string): void {
    this.db.db.prepare(
      `INSERT INTO metadata (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(key, value);
  }

  getDuplicateCount(): number {
    return this.duplicateCount;
  }
}
