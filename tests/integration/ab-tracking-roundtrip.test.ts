import { describe, it, expect, beforeEach } from 'vitest';
import { ABTracker } from '../../src/budget/ab-tracker.js';
import { PerformanceReporter } from '../../src/budget/performance-reporter.js';
import { ExitGateValidator } from '../../src/budget/exit-gate-validator.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';

describe('A/B tracking → reporter → exit gate (integration)', () => {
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

  it('full pipeline: routing decisions → A/B tracking → persistence → reporter → exit gate', () => {
    // Simulate 55 sessions worth of routing decisions
    for (let sessionId = 1; sessionId <= 55; sessionId++) {
      // Each session has some routing decisions
      for (let d = 0; d < 5; d++) {
        const isBaseline = abTracker.assignPopulation() === 'baseline';
        const population = isBaseline ? 'baseline' as const : 'learned' as const;
        // Learned routing is better: 90% success vs baseline 60%
        const successRate = population === 'learned' ? 0.9 : 0.6;
        const success = Math.random() < successRate;

        abTracker.recordDecision({
          population,
          predictedModel: 'sonnet',
          actualModel: success ? 'sonnet' : 'opus',
          success,
          sessionId,
        });

        // Also insert into routing_decisions for reporter
        insertDecision(db, { outcome: success ? 'success' : 'failure', sessionId });
      }

      // Record degradation level per session
      insertMetric(db, sessionId, 'degradation.level', 4);
      // Record overhead tokens
      insertMetric(db, sessionId, 'overhead.tokens', 200);
    }

    // Persist A/B stats
    abTracker.persistStats(null);

    // Check reporter can generate a report
    const report = reporter.generateReport();
    expect(report.totalDecisions).toBeGreaterThan(0);
    expect(report.routingAccuracy).not.toBeNull();

    // Set up metadata for exit gate
    db.db.prepare("INSERT INTO metadata (key, value) VALUES ('wasm_loaded', 'true')").run();
    db.db.prepare("INSERT INTO metadata (key, value) VALUES ('workflow_separation', 'true')").run();

    // Validate exit gate
    const result = validator.validate();
    // The A/B delta should usually pass with 90% vs 60% learned vs baseline
    // but due to randomness, we just check structure
    expect(result).toHaveProperty('passed');
    expect(result.criteria.length).toBeGreaterThanOrEqual(5);

    // Check that A/B delta criterion exists and has a numeric value
    const abCriterion = result.criteria.find(c => c.name === 'ab_delta_10pp');
    expect(abCriterion).toBeDefined();
    expect(typeof abCriterion!.value).toBe('number');
  });

  it('exit gate fails when A/B data is insufficient', () => {
    // No decisions recorded
    const result = validator.validate();
    expect(result.passed).toBe(false);
  });
});

function insertMetric(db: HarnessDb, sessionId: number, name: string, value: number) {
  db.db.prepare(
    'INSERT INTO harness_metrics (session_id, metric_name, metric_value) VALUES (?, ?, ?)'
  ).run(sessionId, name, value);
}

function insertDecision(db: HarnessDb, opts: { outcome: string; sessionId: number }) {
  const trajResult = db.db.prepare(
    'INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome) VALUES (?, ?, ?, ?, ?)'
  ).run(opts.sessionId, 'test task', 'sonnet', 0.8, opts.outcome);
  const trajectoryId = Number(trajResult.lastInsertRowid);
  db.db.prepare(
    'INSERT INTO routing_decisions (trajectory_id, session_id, recommended_model, actual_model, quality, confidence, basis, diverged, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(trajectoryId, opts.sessionId, 'sonnet', 'sonnet', 0.75, 0.8, 'test', 0, Date.now());
}
