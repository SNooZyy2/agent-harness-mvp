import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DbWriteDedup } from '../../src/routing/db-write-dedup.js';
import { openHarnessDb } from '../../src/shared/db.js';

describe('DbWriteDedup', () => {
  let harnessDb: ReturnType<typeof openHarnessDb>;
  let dedup: DbWriteDedup;

  beforeEach(() => {
    harnessDb = openHarnessDb(':memory:');
    dedup = new DbWriteDedup(harnessDb);
  });

  afterEach(() => {
    harnessDb.close();
  });

  describe('trajectory dedup', () => {
    it('inserts first trajectory for a task', () => {
      const id = dedup.insertTrajectoryIfNew({
        sessionId: 1,
        taskDescription: 'fix bug',
        model: 'claude-sonnet-4-6',
        quality: 0.8,
        outcome: 'success',
      });
      expect(id).toBeGreaterThan(0);
    });

    it('rejects duplicate trajectory for same session+task+outcome', () => {
      const id1 = dedup.insertTrajectoryIfNew({
        sessionId: 1,
        taskDescription: 'fix bug',
        model: 'claude-sonnet-4-6',
        quality: 0.8,
        outcome: 'success',
      });
      const id2 = dedup.insertTrajectoryIfNew({
        sessionId: 1,
        taskDescription: 'fix bug',
        model: 'claude-sonnet-4-6',
        quality: 0.8,
        outcome: 'success',
      });
      expect(id1).toBeGreaterThan(0);
      expect(id2).toBeNull();
    });

    it('allows same task with different outcome', () => {
      const id1 = dedup.insertTrajectoryIfNew({
        sessionId: 1,
        taskDescription: 'fix bug',
        model: 'claude-sonnet-4-6',
        quality: 0.8,
        outcome: 'success',
      });
      const id2 = dedup.insertTrajectoryIfNew({
        sessionId: 1,
        taskDescription: 'fix bug',
        model: 'claude-sonnet-4-6',
        quality: 0.3,
        outcome: 'failure',
      });
      expect(id1).toBeGreaterThan(0);
      expect(id2).toBeGreaterThan(0);
    });
  });

  describe('divergence upsert', () => {
    it('inserts divergence record', () => {
      dedup.upsertDivergence({
        sessionId: 1,
        taskCategory: 'code-review',
        recommendedModel: 'claude-sonnet-4-6',
        actualModel: 'claude-opus-4-6',
        outcome: 'success',
      });
      const count = harnessDb.db.prepare(
        'SELECT COUNT(*) as cnt FROM routing_divergences'
      ).get() as { cnt: number };
      expect(count.cnt).toBe(1);
    });

    it('allows multiple divergences for same category (log table)', () => {
      for (let i = 0; i < 3; i++) {
        dedup.upsertDivergence({
          sessionId: i,
          taskCategory: 'code-review',
          recommendedModel: 'claude-sonnet-4-6',
          actualModel: 'claude-opus-4-6',
          outcome: 'success',
        });
      }
      const count = harnessDb.db.prepare(
        'SELECT COUNT(*) as cnt FROM routing_divergences'
      ).get() as { cnt: number };
      expect(count.cnt).toBe(3);
    });
  });

  describe('metadata upsert', () => {
    it('inserts new key-value pair', () => {
      dedup.upsertMetadata('version', '1.0');
      const row = harnessDb.db.prepare(
        'SELECT value FROM metadata WHERE key = ?'
      ).get('version') as { value: string } | undefined;
      expect(row?.value).toBe('1.0');
    });

    it('updates existing key without creating duplicate', () => {
      dedup.upsertMetadata('version', '1.0');
      dedup.upsertMetadata('version', '2.0');
      const count = harnessDb.db.prepare(
        "SELECT COUNT(*) as cnt FROM metadata WHERE key = 'version'"
      ).get() as { cnt: number };
      expect(count.cnt).toBe(1);
      const row = harnessDb.db.prepare(
        'SELECT value FROM metadata WHERE key = ?'
      ).get('version') as { value: string };
      expect(row.value).toBe('2.0');
    });
  });

  it('getDuplicateCount tracks rejected duplicates', () => {
    dedup.insertTrajectoryIfNew({
      sessionId: 1,
      taskDescription: 'fix bug',
      model: 'claude-sonnet-4-6',
      quality: 0.8,
      outcome: 'success',
    });
    dedup.insertTrajectoryIfNew({
      sessionId: 1,
      taskDescription: 'fix bug',
      model: 'claude-sonnet-4-6',
      quality: 0.8,
      outcome: 'success',
    });
    expect(dedup.getDuplicateCount()).toBe(1);
  });
});
