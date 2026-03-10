import { describe, it, expect, beforeEach } from 'vitest';
import { ABTracker } from '../../src/budget/ab-tracker.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';

describe('ABTracker (ADR-008 Tier 3 A/B testing)', () => {
  let db: HarnessDb;
  let tracker: ABTracker;

  beforeEach(() => {
    db = openHarnessDb(':memory:');
    tracker = new ABTracker(db);
  });

  // --- Population assignment ---

  it('assigns decisions to learned (90%) or baseline (10%) populations', () => {
    const counts = { learned: 0, baseline: 0 };
    // Record many decisions and check distribution is roughly 90/10
    for (let i = 0; i < 1000; i++) {
      const population = tracker.assignPopulation();
      counts[population]++;
    }
    // With 1000 samples, baseline should be ~100 (allow 50-150 range)
    expect(counts.baseline).toBeGreaterThanOrEqual(50);
    expect(counts.baseline).toBeLessThanOrEqual(150);
    expect(counts.learned).toBeGreaterThanOrEqual(850);
  });

  it('respects explicit baseline probe from AccuracyGatedBreaker', () => {
    // When breaker says it is baseline probe, population should be baseline
    const population = tracker.assignPopulation(true);
    expect(population).toBe('baseline');
  });

  // --- Decision recording ---

  it('records a routing decision with correct population', () => {
    tracker.recordDecision({
      population: 'learned',
      predictedModel: 'sonnet',
      actualModel: 'sonnet',
      success: true,
      sessionId: 1,
    });
    const stats = tracker.getStats();
    expect(stats.learned.total).toBe(1);
    expect(stats.baseline.total).toBe(0);
  });

  it('records baseline decisions separately', () => {
    tracker.recordDecision({
      population: 'baseline',
      predictedModel: 'haiku',
      actualModel: 'haiku',
      success: true,
      sessionId: 1,
    });
    const stats = tracker.getStats();
    expect(stats.baseline.total).toBe(1);
    expect(stats.learned.total).toBe(0);
  });

  // --- Sliding window accuracy ---

  it('computes sliding window accuracy over 50-decision window', () => {
    // Fill 50 learned decisions: 40 success, 10 failure
    for (let i = 0; i < 40; i++) {
      tracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'sonnet', success: true, sessionId: 1 });
    }
    for (let i = 0; i < 10; i++) {
      tracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'opus', success: false, sessionId: 1 });
    }
    const stats = tracker.getStats();
    expect(stats.learned.accuracy).toBe(0.8);
  });

  it('uses only last 50 decisions in sliding window', () => {
    // Add 60 successes, then 50 failures for learned
    for (let i = 0; i < 60; i++) {
      tracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'sonnet', success: true, sessionId: 1 });
    }
    for (let i = 0; i < 50; i++) {
      tracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'opus', success: false, sessionId: 1 });
    }
    // Window should contain only the last 50 (all failures)
    const stats = tracker.getStats();
    expect(stats.learned.accuracy).toBe(0);
  });

  it('returns null accuracy when fewer decisions than window size', () => {
    tracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'sonnet', success: true, sessionId: 1 });
    const stats = tracker.getStats();
    expect(stats.learned.accuracy).toBeNull();
  });

  // --- Delta computation ---

  it('computes accuracy delta: learned - baseline', () => {
    // 50 learned: 45 success (90%)
    for (let i = 0; i < 45; i++) {
      tracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'sonnet', success: true, sessionId: 1 });
    }
    for (let i = 0; i < 5; i++) {
      tracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'opus', success: false, sessionId: 1 });
    }
    // 50 baseline: 30 success (60%)
    for (let i = 0; i < 30; i++) {
      tracker.recordDecision({ population: 'baseline', predictedModel: 'haiku', actualModel: 'haiku', success: true, sessionId: 1 });
    }
    for (let i = 0; i < 20; i++) {
      tracker.recordDecision({ population: 'baseline', predictedModel: 'haiku', actualModel: 'sonnet', success: false, sessionId: 1 });
    }
    const delta = tracker.getAccuracyDelta();
    // 0.9 - 0.6 = 0.3 (30pp)
    expect(delta).toBeCloseTo(0.3, 5);
  });

  it('returns null delta when either population has insufficient data', () => {
    tracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'sonnet', success: true, sessionId: 1 });
    expect(tracker.getAccuracyDelta()).toBeNull();
  });

  // --- DB persistence ---

  it('persists decisions to harness_metrics table', () => {
    tracker.recordDecision({
      population: 'learned',
      predictedModel: 'sonnet',
      actualModel: 'sonnet',
      success: true,
      sessionId: 1,
    });
    tracker.persistStats(1);

    const row = db.db.prepare(
      "SELECT metric_value FROM harness_metrics WHERE metric_name = 'ab.learned.accuracy'"
    ).get() as { metric_value: number | null } | undefined;
    // Should exist (may be null if insufficient window)
    expect(row).toBeDefined();
  });

  it('persists stats with null sessionId without error', () => {
    tracker.recordDecision({
      population: 'learned',
      predictedModel: 'sonnet',
      actualModel: 'sonnet',
      success: true,
      sessionId: 1,
    });
    // Should not throw when sessionId is null
    expect(() => tracker.persistStats(null)).not.toThrow();

    const rows = db.db.prepare(
      "SELECT session_id, metric_name, metric_value FROM harness_metrics WHERE metric_name LIKE 'ab.%'"
    ).all() as Array<{ session_id: number | null; metric_name: string; metric_value: number | null }>;
    expect(rows.length).toBeGreaterThanOrEqual(1);
    // All rows should have null session_id
    for (const row of rows) {
      expect(row.session_id).toBeNull();
    }
  });

  it('persists delta to harness_metrics', () => {
    // Fill both populations to 50
    for (let i = 0; i < 50; i++) {
      tracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'sonnet', success: true, sessionId: 1 });
      tracker.recordDecision({ population: 'baseline', predictedModel: 'haiku', actualModel: 'haiku', success: true, sessionId: 1 });
    }
    tracker.persistStats(1);

    const row = db.db.prepare(
      "SELECT metric_value FROM harness_metrics WHERE metric_name = 'ab.delta'"
    ).get() as { metric_value: number } | undefined;
    expect(row).toBeDefined();
    expect(row!.metric_value).toBe(0); // Both 100% → delta = 0
  });
});
