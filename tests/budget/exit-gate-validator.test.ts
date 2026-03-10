import { describe, it, expect, beforeEach } from 'vitest';
import { ExitGateValidator } from '../../src/budget/exit-gate-validator.js';
import { ABTracker } from '../../src/budget/ab-tracker.js';
import { PerformanceReporter } from '../../src/budget/performance-reporter.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';

describe('ExitGateValidator (ADR-008 Phase 3 exit criteria)', () => {
  let db: HarnessDb;
  let abTracker: ABTracker;
  let reporter: PerformanceReporter;
  let validator: ExitGateValidator;

  beforeEach(() => {
    db = openHarnessDb(':memory:');
    abTracker = new ABTracker(db);
    reporter = new PerformanceReporter(db);
    validator = new ExitGateValidator({ abTracker, reporter, db });
  });

  // --- Passes when all criteria met ---

  it('returns passed=true when all Phase 3 criteria are met', () => {
    // Fill A/B tracker with data showing >=10pp delta
    for (let i = 0; i < 50; i++) {
      abTracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'sonnet', success: true, sessionId: 1 });
    }
    for (let i = 0; i < 50; i++) {
      abTracker.recordDecision({ population: 'baseline', predictedModel: 'haiku', actualModel: 'haiku', success: i < 35, sessionId: 1 });
    }

    // Insert 50+ sessions with good degradation levels
    for (let i = 1; i <= 55; i++) {
      insertMetric(db, i, 'degradation.level', 4);
    }

    // Mark WASM as loaded and workflow separation with distinct routing patterns
    db.db.prepare("INSERT INTO metadata (key, value) VALUES ('wasm_loaded', 'true')").run();
    insertRoutingDecision(db, 1, 'sona', 'sonnet', 'sonnet');
    insertRoutingDecision(db, 2, 'fallback', 'haiku', 'haiku');

    const result = validator.validate();
    expect(result.passed).toBe(true);
    expect(result.criteria.length).toBeGreaterThanOrEqual(5);
    for (const c of result.criteria) {
      expect(c.passed).toBe(true);
    }
  });

  // --- Fails when any criterion fails ---

  it('fails when A/B delta is below 10pp', () => {
    // Both populations at same accuracy → delta = 0
    for (let i = 0; i < 50; i++) {
      abTracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'sonnet', success: true, sessionId: 1 });
      abTracker.recordDecision({ population: 'baseline', predictedModel: 'haiku', actualModel: 'haiku', success: true, sessionId: 1 });
    }
    for (let i = 1; i <= 55; i++) insertMetric(db, i, 'degradation.level', 4);
    db.db.prepare("INSERT INTO metadata (key, value) VALUES ('wasm_loaded', 'true')").run();
    insertRoutingDecision(db, 1, 'sona', 'sonnet', 'sonnet');
    insertRoutingDecision(db, 2, 'fallback', 'haiku', 'haiku');

    const result = validator.validate();
    expect(result.passed).toBe(false);
    const abCriterion = result.criteria.find(c => c.name === 'ab_delta_10pp');
    expect(abCriterion).toBeDefined();
    expect(abCriterion!.passed).toBe(false);
  });

  it('fails when session count is below 50', () => {
    setupPassingAB(db, abTracker);
    // Only 30 sessions
    for (let i = 1; i <= 30; i++) insertMetric(db, i, 'degradation.level', 4);
    db.db.prepare("INSERT INTO metadata (key, value) VALUES ('wasm_loaded', 'true')").run();
    insertRoutingDecision(db, 1, 'sona', 'sonnet', 'sonnet');
    insertRoutingDecision(db, 2, 'fallback', 'haiku', 'haiku');

    const result = validator.validate();
    expect(result.passed).toBe(false);
    const sessionCriterion = result.criteria.find(c => c.name === 'session_count_50');
    expect(sessionCriterion).toBeDefined();
    expect(sessionCriterion!.passed).toBe(false);
  });

  it('fails when WASM is not loaded', () => {
    setupPassingAB(db, abTracker);
    for (let i = 1; i <= 55; i++) insertMetric(db, i, 'degradation.level', 4);
    insertRoutingDecision(db, 1, 'sona', 'sonnet', 'sonnet');
    insertRoutingDecision(db, 2, 'fallback', 'haiku', 'haiku');
    // No wasm_loaded metadata

    const result = validator.validate();
    expect(result.passed).toBe(false);
    const wasmCriterion = result.criteria.find(c => c.name === 'wasm_loaded');
    expect(wasmCriterion).toBeDefined();
    expect(wasmCriterion!.passed).toBe(false);
  });

  it('fails when degradation stability exceeds 5%', () => {
    setupPassingAB(db, abTracker);
    // 50 sessions, 5 below Level 3 = 10% > 5%
    for (let i = 1; i <= 45; i++) insertMetric(db, i, 'degradation.level', 4);
    for (let i = 46; i <= 50; i++) insertMetric(db, i, 'degradation.level', 2);
    db.db.prepare("INSERT INTO metadata (key, value) VALUES ('wasm_loaded', 'true')").run();
    insertRoutingDecision(db, 1, 'sona', 'sonnet', 'sonnet');
    insertRoutingDecision(db, 2, 'fallback', 'haiku', 'haiku');

    const result = validator.validate();
    expect(result.passed).toBe(false);
    const stabilityCriterion = result.criteria.find(c => c.name === 'degradation_stability');
    expect(stabilityCriterion).toBeDefined();
    expect(stabilityCriterion!.passed).toBe(false);
  });

  it('fails when workflow separation is not active', () => {
    setupPassingAB(db, abTracker);
    for (let i = 1; i <= 55; i++) insertMetric(db, i, 'degradation.level', 4);
    db.db.prepare("INSERT INTO metadata (key, value) VALUES ('wasm_loaded', 'true')").run();
    // Only one routing pattern — no separation
    insertRoutingDecision(db, 1, 'fallback', 'sonnet', 'sonnet');

    const result = validator.validate();
    expect(result.passed).toBe(false);
    const wfCriterion = result.criteria.find(c => c.name === 'workflow_separation');
    expect(wfCriterion).toBeDefined();
    expect(wfCriterion!.passed).toBe(false);
  });

  // --- GROUP BY edge case (m2) ---

  it('checkDegradationStability uses MIN for multi-record sessions', () => {
    setupPassingAB(db, abTracker);
    db.db.prepare("INSERT INTO metadata (key, value) VALUES ('wasm_loaded', 'true')").run();
    insertRoutingDecision(db, 1, 'sona', 'sonnet', 'sonnet');
    insertRoutingDecision(db, 2, 'fallback', 'haiku', 'haiku');

    // Session 1: two records — level 4 and level 2. MIN = 2 (below 3).
    insertMetric(db, 1, 'degradation.level', 4);
    insertMetric(db, 1, 'degradation.level', 2);
    // Sessions 2-51: all level 4
    for (let i = 2; i <= 51; i++) insertMetric(db, i, 'degradation.level', 4);

    const result = validator.validate();
    const stabilityCriterion = result.criteria.find(c => c.name === 'degradation_stability');
    expect(stabilityCriterion).toBeDefined();
    // 1 out of 51 sessions below level 3 = ~1.96% <= 5%, should pass
    expect(stabilityCriterion!.passed).toBe(true);
    // The value should reflect MIN aggregation: session 1 has MIN=2, counted as below level 3
    expect(stabilityCriterion!.value).toBeCloseTo(1 / 51, 3);
  });

  it('checkDegradationStability fails when MIN across multi-record sessions drops below level 3', () => {
    setupPassingAB(db, abTracker);
    db.db.prepare("INSERT INTO metadata (key, value) VALUES ('wasm_loaded', 'true')").run();
    insertRoutingDecision(db, 1, 'sona', 'sonnet', 'sonnet');
    insertRoutingDecision(db, 2, 'fallback', 'haiku', 'haiku');

    // 10 sessions with mixed records where MIN is below 3
    for (let i = 1; i <= 10; i++) {
      insertMetric(db, i, 'degradation.level', 4);
      insertMetric(db, i, 'degradation.level', 1);
    }
    // 40 sessions with level 4
    for (let i = 11; i <= 50; i++) insertMetric(db, i, 'degradation.level', 4);

    const result = validator.validate();
    const stabilityCriterion = result.criteria.find(c => c.name === 'degradation_stability');
    expect(stabilityCriterion).toBeDefined();
    // 10 out of 50 = 20% > 5%, should fail
    expect(stabilityCriterion!.passed).toBe(false);
    expect(stabilityCriterion!.value).toBeCloseTo(0.2, 3);
  });

  // --- Result structure ---

  it('returns structured result with all criteria', () => {
    const result = validator.validate();
    expect(result).toHaveProperty('passed');
    expect(result).toHaveProperty('criteria');
    expect(Array.isArray(result.criteria)).toBe(true);
    for (const c of result.criteria) {
      expect(c).toHaveProperty('name');
      expect(c).toHaveProperty('passed');
      expect(c).toHaveProperty('value');
      expect(c).toHaveProperty('threshold');
    }
  });
});

function insertMetric(db: HarnessDb, sessionId: number, name: string, value: number) {
  db.db.prepare(
    'INSERT INTO harness_metrics (session_id, metric_name, metric_value) VALUES (?, ?, ?)'
  ).run(sessionId, name, value);
}

function setupPassingAB(db: HarnessDb, abTracker: ABTracker) {
  // Learned: 100% accuracy, Baseline: 60% accuracy → delta = 40pp
  for (let i = 0; i < 50; i++) {
    abTracker.recordDecision({ population: 'learned', predictedModel: 'sonnet', actualModel: 'sonnet', success: true, sessionId: 1 });
  }
  for (let i = 0; i < 50; i++) {
    abTracker.recordDecision({ population: 'baseline', predictedModel: 'haiku', actualModel: 'haiku', success: i < 30, sessionId: 1 });
  }
}

function insertRoutingDecision(db: HarnessDb, sessionId: number, basis: string, recommended: string, actual: string) {
  db.db.prepare(
    'INSERT INTO routing_decisions (session_id, recommended_model, actual_model, confidence, basis, timestamp) VALUES (?, ?, ?, 0.8, ?, ?)'
  ).run(sessionId, recommended, actual, basis, Date.now());
}
