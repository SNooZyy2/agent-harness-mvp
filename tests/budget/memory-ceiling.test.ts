import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MemoryCeiling } from '../../src/budget/memory-ceiling.js';
import { openHarnessDb } from '../../src/shared/db.js';

describe('MemoryCeiling', () => {
  let harnessDb: ReturnType<typeof openHarnessDb>;

  beforeEach(() => {
    harnessDb = openHarnessDb(':memory:');
  });

  afterEach(() => {
    harnessDb.close();
  });

  it('does not evict when under ceiling', () => {
    const ceiling = new MemoryCeiling(harnessDb, 500); // 500MB — well above actual
    const result = ceiling.enforceIfNeeded();
    expect(result.evicted).toBe(false);
  });

  it('evictOldTrajectories keeps most recent 500', () => {
    // Insert 600 trajectories
    for (let i = 0; i < 600; i++) {
      harnessDb.db.prepare(
        `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
         VALUES (?, ?, ?, ?, ?)`
      ).run(1, `task-${i}`, 'claude-sonnet-4-6', 0.8, 'success');
    }
    const ceiling = new MemoryCeiling(harnessDb, 500);
    ceiling.evictOldTrajectories(500);

    const count = harnessDb.db.prepare(
      'SELECT COUNT(*) as cnt FROM sona_trajectories'
    ).get() as { cnt: number };
    expect(count.cnt).toBe(500);
  });

  it('evictOldTrajectories preserves newest entries', () => {
    for (let i = 0; i < 10; i++) {
      harnessDb.db.prepare(
        `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
         VALUES (?, ?, ?, ?, ?)`
      ).run(1, `task-${i}`, 'claude-sonnet-4-6', 0.8, 'success');
    }
    const ceiling = new MemoryCeiling(harnessDb, 500);
    ceiling.evictOldTrajectories(5);

    const rows = harnessDb.db.prepare(
      'SELECT task_description FROM sona_trajectories ORDER BY trajectory_id ASC'
    ).all() as Array<{ task_description: string }>;
    // Should keep task-5 through task-9 (newest 5)
    expect(rows[0]!.task_description).toBe('task-5');
    expect(rows[4]!.task_description).toBe('task-9');
  });

  it('logs eviction count', () => {
    for (let i = 0; i < 20; i++) {
      harnessDb.db.prepare(
        `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
         VALUES (?, ?, ?, ?, ?)`
      ).run(1, `task-${i}`, 'claude-sonnet-4-6', 0.8, 'success');
    }
    const ceiling = new MemoryCeiling(harnessDb, 500);
    const evicted = ceiling.evictOldTrajectories(10);
    expect(evicted).toBe(10);
  });

  it('getEvictionCount tracks total evictions', () => {
    for (let i = 0; i < 20; i++) {
      harnessDb.db.prepare(
        `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
         VALUES (?, ?, ?, ?, ?)`
      ).run(1, `task-${i}`, 'claude-sonnet-4-6', 0.8, 'success');
    }
    const ceiling = new MemoryCeiling(harnessDb, 500);
    ceiling.evictOldTrajectories(10);
    expect(ceiling.getEvictionCount()).toBe(10);
  });
});
