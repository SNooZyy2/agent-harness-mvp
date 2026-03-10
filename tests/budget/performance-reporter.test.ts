import { describe, it, expect, beforeEach } from 'vitest';
import { PerformanceReporter } from '../../src/budget/performance-reporter.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';

describe('PerformanceReporter (ADR-008 Phase 3)', () => {
  let db: HarnessDb;
  let reporter: PerformanceReporter;

  beforeEach(() => {
    db = openHarnessDb(':memory:');
    reporter = new PerformanceReporter(db);
  });

  // --- Token savings ---

  it('computes token savings vs estimated baseline', () => {
    // Record some overhead.tokens metrics
    insertMetric(db, 1, 'overhead.tokens', 200);
    insertMetric(db, 2, 'overhead.tokens', 300);
    // Baseline estimate = 1000 tokens per session (hard ceiling)
    // Actual total = 500 over 2 sessions
    // Savings = (2 * 1000 - 500) / (2 * 1000) = 0.75
    const report = reporter.generateReport();
    expect(report.tokenSavings).not.toBeNull();
    expect(report.tokenSavings!).toBeGreaterThan(0);
  });

  it('returns null token savings when no overhead data', () => {
    const report = reporter.generateReport();
    expect(report.tokenSavings).toBeNull();
  });

  // --- Learning velocity ---

  it('computes learning velocity as slope of accuracy over decisions', () => {
    // Insert routing decisions with improving accuracy
    for (let i = 0; i < 5; i++) insertDecision(db, { outcome: 'failure', sessionId: 1 });
    for (let i = 0; i < 5; i++) insertDecision(db, { outcome: 'success', sessionId: 1 });
    for (let i = 0; i < 10; i++) insertDecision(db, { outcome: 'success', sessionId: 2 });

    const report = reporter.generateReport();
    expect(report.learningVelocity).not.toBeNull();
    // Accuracy is improving (more successes later) → positive velocity
    expect(report.learningVelocity!).toBeGreaterThanOrEqual(0);
  });

  it('returns null learning velocity with insufficient data', () => {
    const report = reporter.generateReport();
    expect(report.learningVelocity).toBeNull();
  });

  // --- Session stability ---

  it('computes session stability from degradation metrics', () => {
    // Record degradation level for sessions
    insertMetric(db, 1, 'degradation.level', 4); // Full — stable
    insertMetric(db, 2, 'degradation.level', 4); // Full — stable
    insertMetric(db, 3, 'degradation.level', 2); // Static — below Level 3
    insertMetric(db, 4, 'degradation.level', 4); // Full — stable

    const report = reporter.generateReport();
    // 1 out of 4 sessions below Level 3 = 25%
    expect(report.sessionStability).not.toBeNull();
    expect(report.sessionStability!.totalSessions).toBe(4);
    expect(report.sessionStability!.belowLevel3Count).toBe(1);
    expect(report.sessionStability!.belowLevel3Pct).toBeCloseTo(0.25, 5);
  });

  it('computes deterministic session stability with multi-record sessions', () => {
    // Session 1: multiple records, worst is level 2 (below Level 3)
    insertMetric(db, 1, 'degradation.level', 4);
    insertMetric(db, 1, 'degradation.level', 2);
    insertMetric(db, 1, 'degradation.level', 3);
    // Session 2: multiple records, worst is level 4 (stable)
    insertMetric(db, 2, 'degradation.level', 4);
    insertMetric(db, 2, 'degradation.level', 4);
    // Session 3: single record, level 1 (below Level 3)
    insertMetric(db, 3, 'degradation.level', 1);

    const report = reporter.generateReport();
    expect(report.sessionStability).not.toBeNull();
    // 3 sessions total; MIN per session: s1=2, s2=4, s3=1
    // Sessions with MIN < 3: s1=2 and s3=1, so 2 below Level 3
    expect(report.sessionStability!.totalSessions).toBe(3);
    expect(report.sessionStability!.belowLevel3Count).toBe(2);
    expect(report.sessionStability!.belowLevel3Pct).toBeCloseTo(2 / 3, 5);
  });

  it('returns null session stability with no degradation data', () => {
    const report = reporter.generateReport();
    expect(report.sessionStability).toBeNull();
  });

  // --- Report structure ---

  it('generates a complete report with all fields', () => {
    const report = reporter.generateReport();
    expect(report).toHaveProperty('tokenSavings');
    expect(report).toHaveProperty('learningVelocity');
    expect(report).toHaveProperty('sessionStability');
    expect(report).toHaveProperty('routingAccuracy');
    expect(report).toHaveProperty('totalDecisions');
    expect(report).toHaveProperty('generatedAt');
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
