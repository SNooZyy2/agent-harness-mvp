import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DbWriteDedup } from '../../src/routing/db-write-dedup.js';
import { openHarnessDb, type HarnessDb } from '../../src/shared/db.js';

describe('DbWriteDedup — D13 Layer 3 (ADR-004 Part 8)', () => {
  let db: HarnessDb;

  beforeEach(() => {
    db = openHarnessDb(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('first trajectory is always new', () => {
    const dedup = new DbWriteDedup();
    expect(dedup.isNewTrajectory(1, 'fix bug', 'success')).toBe(true);
  });

  it('duplicate trajectory returns false', () => {
    const dedup = new DbWriteDedup();
    dedup.isNewTrajectory(1, 'fix bug', 'success');
    expect(dedup.isNewTrajectory(1, 'fix bug', 'success')).toBe(false);
  });

  it('different session is new', () => {
    const dedup = new DbWriteDedup();
    dedup.isNewTrajectory(1, 'fix bug', 'success');
    expect(dedup.isNewTrajectory(2, 'fix bug', 'success')).toBe(true);
  });

  it('different outcome is new', () => {
    const dedup = new DbWriteDedup();
    dedup.isNewTrajectory(1, 'fix bug', 'success');
    expect(dedup.isNewTrajectory(1, 'fix bug', 'failure')).toBe(true);
  });

  it('tracks duplicate count', () => {
    const dedup = new DbWriteDedup();
    dedup.isNewTrajectory(1, 'fix bug', 'success');
    dedup.isNewTrajectory(1, 'fix bug', 'success');
    expect(dedup.getStats().duplicates).toBe(1);
  });

  it('upsertMetadata writes and updates', () => {
    const dedup = new DbWriteDedup();
    dedup.upsertMetadata(db, 'test_key', 'value1');
    const row1 = db.db.prepare('SELECT value FROM metadata WHERE key = ?').get('test_key') as { value: string };
    expect(row1.value).toBe('value1');

    dedup.upsertMetadata(db, 'test_key', 'value2');
    const row2 = db.db.prepare('SELECT value FROM metadata WHERE key = ?').get('test_key') as { value: string };
    expect(row2.value).toBe('value2');
  });
});
