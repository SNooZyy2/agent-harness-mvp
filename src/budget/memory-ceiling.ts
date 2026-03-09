import type { HarnessDb } from '../shared/types.js';

interface EnforceResult {
  readonly evicted: boolean;
  readonly evictedCount: number;
  readonly rssMb: number;
}

const DEFAULT_CEILING_MB = 200;
const DEFAULT_RETENTION = 500;

/**
 * MemoryCeiling — enforces 200MB hard ceiling with LRU eviction (ADR-005 Part 8).
 *
 * When RSS exceeds ceiling: evict oldest trajectories (keep most recent 500),
 * log eviction to metrics. Never crash — degrade gracefully.
 */
export class MemoryCeiling {
  private readonly db: HarnessDb;
  private readonly ceilingMb: number;
  private readonly retention: number;
  private totalEvictions = 0;

  constructor(db: HarnessDb, ceilingMb: number = DEFAULT_CEILING_MB, retention: number = DEFAULT_RETENTION) {
    this.db = db;
    this.ceilingMb = ceilingMb;
    this.retention = retention;
  }

  enforceIfNeeded(): EnforceResult {
    const rssMb = process.memoryUsage().rss / 1024 / 1024;

    if (rssMb <= this.ceilingMb) {
      return { evicted: false, evictedCount: 0, rssMb };
    }

    const evictedCount = this.evictOldTrajectories(this.retention);
    return { evicted: evictedCount > 0, evictedCount, rssMb };
  }

  /**
   * Keep only the most recent `retention` trajectories, delete the rest.
   * Returns the number of evicted rows.
   */
  evictOldTrajectories(retention: number): number {
    const total = this.db.db.prepare(
      'SELECT COUNT(*) as cnt FROM sona_trajectories'
    ).get() as { cnt: number };

    if (total.cnt <= retention) return 0;

    const toDelete = total.cnt - retention;
    this.db.db.prepare(
      `DELETE FROM sona_trajectories
       WHERE trajectory_id IN (
         SELECT trajectory_id FROM sona_trajectories
         ORDER BY trajectory_id ASC
         LIMIT ?
       )`
    ).run(toDelete);

    this.totalEvictions += toDelete;
    return toDelete;
  }

  getEvictionCount(): number {
    return this.totalEvictions;
  }
}
