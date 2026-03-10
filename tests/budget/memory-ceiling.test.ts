import { describe, it, expect, beforeEach } from 'vitest';
import { MemoryCeiling } from '../../src/budget/memory-ceiling.js';
import { MetricsCollector } from '../../src/budget/metrics-collector.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';

describe('MemoryCeiling (ADR-005 B3)', () => {
  let db: HarnessDb;
  let metrics: MetricsCollector;

  beforeEach(() => {
    db = openHarnessDb(':memory:');
    metrics = new MetricsCollector(db);
  });

  it('no eviction when RSS below ceiling', () => {
    const ceiling = new MemoryCeiling(db, metrics, { maxRssMb: 200 }, () => ({ rss: 100 * 1024 * 1024 }));
    const result = ceiling.check();
    expect(result.evicted).toBe(false);
    expect(result.trajectoriesEvicted).toBe(0);
  });

  it('eviction triggered when RSS exceeds 200MB', () => {
    // Seed 600 trajectories
    for (let i = 0; i < 600; i++) {
      db.db.prepare('INSERT INTO sona_trajectories (task_description, model, quality) VALUES (?, ?, ?)').run(`task ${i}`, 'sonnet', 0.5);
    }
    expect(db.getTrajectoryCount()).toBe(600);

    const ceiling = new MemoryCeiling(db, metrics, { maxRssMb: 200, trajectoryRetention: 500 }, () => ({ rss: 250 * 1024 * 1024 }));
    const result = ceiling.check();
    expect(result.evicted).toBe(true);
    expect(result.trajectoriesEvicted).toBe(100);
  });

  it('keeps most recent 500 trajectories after eviction', () => {
    for (let i = 0; i < 600; i++) {
      db.db.prepare('INSERT INTO sona_trajectories (task_description, model, quality) VALUES (?, ?, ?)').run(`task ${i}`, 'sonnet', 0.5);
    }

    const ceiling = new MemoryCeiling(db, metrics, { maxRssMb: 200, trajectoryRetention: 500 }, () => ({ rss: 250 * 1024 * 1024 }));
    ceiling.check();
    expect(db.getTrajectoryCount()).toBe(500);
  });

  it('logs resource.eviction_count metric after eviction', () => {
    for (let i = 0; i < 600; i++) {
      db.db.prepare('INSERT INTO sona_trajectories (task_description, model, quality) VALUES (?, ?, ?)').run(`task ${i}`, 'sonnet', 0.5);
    }

    const ceiling = new MemoryCeiling(db, metrics, { maxRssMb: 200, trajectoryRetention: 500 }, () => ({ rss: 250 * 1024 * 1024 }));
    ceiling.check();

    const row = db.db.prepare("SELECT metric_value FROM harness_metrics WHERE metric_name = 'resource.eviction_count'").get() as { metric_value: number } | undefined;
    expect(row).toBeDefined();
    expect(row!.metric_value).toBe(100);
  });

  it('never crashes during eviction (graceful degradation)', () => {
    // Even with an empty DB, eviction should not throw
    const ceiling = new MemoryCeiling(db, metrics, { maxRssMb: 200, trajectoryRetention: 500 }, () => ({ rss: 250 * 1024 * 1024 }));
    expect(() => ceiling.check()).not.toThrow();
  });

  it('eviction returns correct count of removed trajectories', () => {
    for (let i = 0; i < 510; i++) {
      db.db.prepare('INSERT INTO sona_trajectories (task_description, model, quality) VALUES (?, ?, ?)').run(`task ${i}`, 'sonnet', 0.5);
    }

    const ceiling = new MemoryCeiling(db, metrics, { maxRssMb: 200, trajectoryRetention: 500 }, () => ({ rss: 250 * 1024 * 1024 }));
    const result = ceiling.check();
    expect(result.trajectoriesEvicted).toBe(10);
  });
});
