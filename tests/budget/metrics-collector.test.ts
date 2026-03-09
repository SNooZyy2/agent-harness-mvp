import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MetricsCollector } from '../../src/budget/metrics-collector.js';
import { openHarnessDb } from '../../src/shared/db.js';

describe('MetricsCollector', () => {
  let harnessDb: ReturnType<typeof openHarnessDb>;
  let collector: MetricsCollector;

  beforeEach(() => {
    harnessDb = openHarnessDb(':memory:');
    collector = new MetricsCollector(harnessDb);
  });

  afterEach(() => {
    harnessDb.close();
  });

  describe('Tier 1: Learning Metrics', () => {
    it('routing.accuracy returns null when fewer than 5 decisions', () => {
      seedDecisions(harnessDb, 3, 1.0);
      const metrics = collector.computeAll(1);
      expect(metrics.routingAccuracy).toBeNull();
    });

    it('routing.accuracy computes from real data when ≥5 decisions', () => {
      // 8 successes, 2 failures
      seedDecisions(harnessDb, 8, 1.0);
      seedDecisions(harnessDb, 2, 0.0);
      const metrics = collector.computeAll(1);
      expect(metrics.routingAccuracy).toBeCloseTo(0.8, 2);
    });

    it('routing.velocity computes second-half minus first-half rate', () => {
      // First 5: 3 success, 2 fail → 0.6
      // Last 5: 5 success → 1.0
      // Velocity: 0.4
      for (let i = 0; i < 3; i++) seedDecision(harnessDb, 1, 'success');
      for (let i = 0; i < 2; i++) seedDecision(harnessDb, 1, 'failure');
      for (let i = 0; i < 5; i++) seedDecision(harnessDb, 1, 'success');
      const metrics = collector.computeAll(1);
      expect(metrics.routingVelocity).toBeCloseTo(0.4, 2);
    });

    it('routing.health returns needs-data when accuracy is null', () => {
      const metrics = collector.computeAll(1);
      expect(metrics.routingHealth).toBe('needs-data');
    });

    it('routing.health returns healthy when accuracy >0.7', () => {
      seedDecisions(harnessDb, 8, 1.0);
      seedDecisions(harnessDb, 1, 0.0);
      const metrics = collector.computeAll(1);
      expect(metrics.routingHealth).toBe('healthy');
    });

    it('routing.health returns learning when accuracy 0.5-0.7', () => {
      seedDecisions(harnessDb, 6, 1.0);
      seedDecisions(harnessDb, 4, 0.0);
      const metrics = collector.computeAll(1);
      expect(metrics.routingHealth).toBe('learning');
    });

    it('patterns.learned counts stored patterns', () => {
      harnessDb.db.prepare(
        'INSERT INTO sona_patterns (pattern_id, centroid, member_count) VALUES (?, ?, ?)'
      ).run(1, Buffer.from([0]), 5);
      harnessDb.db.prepare(
        'INSERT INTO sona_patterns (pattern_id, centroid, member_count) VALUES (?, ?, ?)'
      ).run(2, Buffer.from([0]), 3);
      const metrics = collector.computeAll(1);
      expect(metrics.patternsLearned).toBe(2);
    });
  });

  describe('Tier 2: Harness-Specific Metrics', () => {
    it('overhead.tokens returns null when no data', () => {
      const metrics = collector.computeAll(1);
      expect(metrics.overheadTokens).toBeNull();
    });

    it('overhead.tokens returns average from metrics table', () => {
      insertMetric(harnessDb, 1, 'overhead.tokens', 500);
      insertMetric(harnessDb, 1, 'overhead.tokens', 700);
      const metrics = collector.computeAll(1);
      expect(metrics.overheadTokens).toBeCloseTo(600, 0);
    });

    it('waste.misroutes returns null when no dispatches', () => {
      const metrics = collector.computeAll(1);
      expect(metrics.wasteMisroutes).toBeNull();
    });

    it('waste.duplicates returns null when no data', () => {
      const metrics = collector.computeAll(1);
      expect(metrics.wasteDuplicates).toBeNull();
    });
  });

  describe('Session isolation', () => {
    it('getTrajectories scopes to the requested sessionId', () => {
      seedDecision(harnessDb, 1, 'success');
      seedDecision(harnessDb, 1, 'success');
      seedDecision(harnessDb, 2, 'failure');
      seedDecision(harnessDb, 2, 'failure');
      seedDecision(harnessDb, 2, 'failure');
      // Seed enough for session 1 to have ≥5 decisions
      for (let i = 0; i < 4; i++) seedDecision(harnessDb, 1, 'success');
      for (let i = 0; i < 3; i++) seedDecision(harnessDb, 2, 'failure');

      // Session 1: 6 success / 6 total = 1.0
      const m1 = collector.computeAll(1);
      expect(m1.routingAccuracy).toBeCloseTo(1.0, 2);

      // Session 2: 0 success / 6 total = 0.0
      const m2 = collector.computeAll(2);
      expect(m2.routingAccuracy).toBeCloseTo(0.0, 2);
    });
  });

  describe('Metrics integrity', () => {
    it('never returns fabricated values — all null when no data', () => {
      const metrics = collector.computeAll(1);
      expect(metrics.routingAccuracy).toBeNull();
      expect(metrics.routingVelocity).toBeNull();
      expect(metrics.overheadTokens).toBeNull();
      expect(metrics.wasteMisroutes).toBeNull();
      expect(metrics.wasteDuplicates).toBeNull();
      expect(metrics.findingsPerAgent).toBeNull();
      expect(metrics.findingsPer1kTokens).toBeNull();
    });

    it('no metric is ever a hardcoded constant', () => {
      // With real data, metrics should reflect actual values
      seedDecisions(harnessDb, 10, 1.0);
      const m1 = collector.computeAll(1);

      seedDecision(harnessDb, 1, 'failure');
      const m2 = collector.computeAll(1);

      // Accuracy should change with new data, not be hardcoded
      expect(m1.routingAccuracy).not.toBe(m2.routingAccuracy);
    });
  });

  describe('recordMetric', () => {
    it('stores metric in harness_metrics table', () => {
      collector.recordMetric(1, 'overhead.tokens', 750);
      const row = harnessDb.db.prepare(
        'SELECT metric_value FROM harness_metrics WHERE metric_name = ?'
      ).get('overhead.tokens') as { metric_value: number };
      expect(row.metric_value).toBe(750);
    });

    it('stores metadata as JSON', () => {
      collector.recordMetric(1, 'overhead.tokens', 750, { component: 'routing' });
      const row = harnessDb.db.prepare(
        'SELECT metadata FROM harness_metrics WHERE metric_name = ?'
      ).get('overhead.tokens') as { metadata: string };
      expect(JSON.parse(row.metadata).component).toBe('routing');
    });
  });
});

// Helpers
function seedDecisions(db: ReturnType<typeof openHarnessDb>, count: number, quality: number): void {
  const outcome = quality >= 0.5 ? 'success' : 'failure';
  for (let i = 0; i < count; i++) {
    seedDecision(db, 1, outcome);
  }
}

function seedDecision(db: ReturnType<typeof openHarnessDb>, sessionId: number, outcome: string): void {
  db.db.prepare(
    `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
     VALUES (?, ?, ?, ?, ?)`
  ).run(sessionId, `task-${Date.now()}-${Math.random()}`, 'claude-sonnet-4-6',
    outcome === 'success' ? 0.8 : 0.2, outcome);
}

function insertMetric(db: ReturnType<typeof openHarnessDb>, sessionId: number, name: string, value: number): void {
  db.db.prepare(
    'INSERT INTO harness_metrics (session_id, metric_name, metric_value) VALUES (?, ?, ?)'
  ).run(sessionId, name, value);
}
