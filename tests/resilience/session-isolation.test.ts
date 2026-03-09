import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SessionIsolator } from '../../src/resilience/session-isolation.js';
import { openHarnessDb } from '../../src/shared/db.js';

describe('SessionIsolator', () => {
  let harnessDb: ReturnType<typeof openHarnessDb>;
  let isolator: SessionIsolator;

  beforeEach(() => {
    harnessDb = openHarnessDb(':memory:');
    isolator = new SessionIsolator(harnessDb);
  });

  afterEach(() => {
    harnessDb.close();
  });

  it('quarantine marks session trajectories as quarantined', () => {
    // Insert trajectories for session 1
    harnessDb.db.prepare(
      `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
       VALUES (?, ?, ?, ?, ?)`
    ).run(1, 'task-1', 'claude-sonnet-4-6', 0.8, 'success');
    harnessDb.db.prepare(
      `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
       VALUES (?, ?, ?, ?, ?)`
    ).run(1, 'task-2', 'claude-sonnet-4-6', 0.6, 'success');

    const result = isolator.quarantine(1);
    expect(result.deletedTrajectories).toBe(2);
  });

  it('quarantine deletes trajectories atomically', () => {
    harnessDb.db.prepare(
      `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
       VALUES (?, ?, ?, ?, ?)`
    ).run(1, 'task-1', 'claude-sonnet-4-6', 0.8, 'success');
    harnessDb.db.prepare(
      `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
       VALUES (?, ?, ?, ?, ?)`
    ).run(2, 'task-2', 'claude-sonnet-4-6', 0.8, 'success');

    isolator.quarantine(1);

    const remaining = harnessDb.db.prepare(
      'SELECT COUNT(*) as cnt FROM sona_trajectories'
    ).get() as { cnt: number };
    expect(remaining.cnt).toBe(1); // Only session 2 remains
  });

  it('quarantine also deletes routing divergences for session', () => {
    harnessDb.db.prepare(
      `INSERT INTO routing_divergences (session_id, task_category, recommended_model, actual_model, outcome)
       VALUES (?, ?, ?, ?, ?)`
    ).run(1, 'test', 'sonnet', 'opus', 'success');

    const result = isolator.quarantine(1);
    expect(result.deletedDivergences).toBe(1);

    const remaining = harnessDb.db.prepare(
      'SELECT COUNT(*) as cnt FROM routing_divergences WHERE session_id = 1'
    ).get() as { cnt: number };
    expect(remaining.cnt).toBe(0);
  });

  it('quarantine separately counts deleted metrics', () => {
    harnessDb.db.prepare(
      'INSERT INTO harness_metrics (session_id, metric_name, metric_value) VALUES (?, ?, ?)'
    ).run(1, 'overhead.tokens', 500);
    harnessDb.db.prepare(
      'INSERT INTO harness_metrics (session_id, metric_name, metric_value) VALUES (?, ?, ?)'
    ).run(1, 'waste.misroutes', 3);

    const result = isolator.quarantine(1);
    expect(result.deletedMetrics).toBe(2);
    expect(result.deletedDivergences).toBe(0);
  });

  it('quarantine returns zero when session has no data', () => {
    const result = isolator.quarantine(999);
    expect(result.deletedTrajectories).toBe(0);
  });
});
