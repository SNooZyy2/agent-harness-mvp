import type { HarnessDb } from '../shared/types.js';
import type { MetricsCollector } from './metrics-collector.js';

/**
 * Memory ceiling enforcement (ADR-005).
 *
 * When process.memoryUsage().rss exceeds maxRssMb:
 *   1. Evict oldest SONA trajectories (keep most recent 500)
 *   2. Log eviction to harness_metrics (resource.eviction_count)
 *   3. Never crash — degrade gracefully
 */

export interface MemoryCeilingConfig {
  readonly maxRssMb: number;
  readonly trajectoryRetention: number;
  readonly checkIntervalMs: number;
}

const DEFAULT_CONFIG: MemoryCeilingConfig = {
  maxRssMb: 200,
  trajectoryRetention: 500,
  checkIntervalMs: 60_000,
};

export interface EvictionResult {
  readonly evicted: boolean;
  readonly trajectoriesEvicted: number;
  readonly rssBefore: number;
  readonly rssAfter: number;
}

export class MemoryCeiling {
  private readonly config: MemoryCeilingConfig;
  private readonly db: HarnessDb;
  private readonly metrics: MetricsCollector | null;
  private checkTimer: ReturnType<typeof setInterval> | null = null;
  private _getMemoryUsage: () => { rss: number };

  constructor(
    db: HarnessDb,
    metrics: MetricsCollector | null,
    config?: Partial<MemoryCeilingConfig>,
    getMemoryUsage?: () => { rss: number },
  ) {
    this.db = db;
    this.metrics = metrics;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this._getMemoryUsage = getMemoryUsage ?? (() => process.memoryUsage());
  }

  /** Start periodic memory checks. */
  startPeriodicCheck(): void {
    if (this.checkTimer) return;
    this.checkTimer = setInterval(() => this.check(), this.config.checkIntervalMs);
  }

  /** Stop periodic memory checks. */
  stopPeriodicCheck(): void {
    if (this.checkTimer) {
      clearInterval(this.checkTimer);
      this.checkTimer = null;
    }
  }

  /** Check memory usage and evict if over ceiling. */
  check(): EvictionResult {
    const rssBefore = this._getMemoryUsage().rss / (1024 * 1024);

    if (rssBefore <= this.config.maxRssMb) {
      return { evicted: false, trajectoriesEvicted: 0, rssBefore, rssAfter: rssBefore };
    }

    const trajectoriesEvicted = this.evictTrajectories();
    const rssAfter = this._getMemoryUsage().rss / (1024 * 1024);

    // Log eviction metric
    if (this.metrics && trajectoriesEvicted > 0) {
      try {
        this.metrics.recordMetric(null, 'resource.eviction_count', trajectoriesEvicted, {
          rssBefore,
          rssAfter,
          retention: this.config.trajectoryRetention,
        });
      } catch { /* non-fatal */ }
    }

    return { evicted: trajectoriesEvicted > 0, trajectoriesEvicted, rssBefore, rssAfter };
  }

  /** Evict oldest trajectories, keeping the most recent N. */
  private evictTrajectories(): number {
    try {
      const result = this.db.db.prepare(`
        DELETE FROM sona_trajectories
        WHERE trajectory_id NOT IN (
          SELECT trajectory_id FROM sona_trajectories
          ORDER BY created_at DESC
          LIMIT ?
        )
      `).run(this.config.trajectoryRetention);
      return result.changes;
    } catch {
      return 0;
    }
  }
}
