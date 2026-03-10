import { describe, it, expect, beforeEach } from 'vitest';
import { MetricsCollector } from '../../src/budget/metrics-collector.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';

describe('MetricsCollector (ADR-005 B1)', () => {
  let db: HarnessDb;
  let collector: MetricsCollector;

  beforeEach(() => {
    db = openHarnessDb(':memory:');
    collector = new MetricsCollector(db);
  });

  // --- Integrity rule: null when insufficient data ---

  it('routing.accuracy returns null when < 5 decisions', () => {
    for (let i = 0; i < 4; i++) {
      insertDecision(db, { diverged: 0 });
    }
    const metrics = collector.computeLearningMetrics();
    expect(metrics.accuracy).toBeNull();
  });

  it('routing.accuracy computes correctly: successful / total', () => {
    for (let i = 0; i < 8; i++) insertDecision(db, { diverged: 0 });
    for (let i = 0; i < 2; i++) insertDecision(db, { diverged: 1 });
    const metrics = collector.computeLearningMetrics();
    expect(metrics.accuracy).toBe(0.8);
  });

  it('routing.velocity returns null when < 10 decisions', () => {
    for (let i = 0; i < 9; i++) insertDecision(db, { diverged: 0 });
    const metrics = collector.computeLearningMetrics();
    expect(metrics.velocity).toBeNull();
  });

  it('routing.velocity = second-half rate minus first-half rate', () => {
    // First 5: 2 successes, 3 divergences
    for (let i = 0; i < 2; i++) insertDecision(db, { diverged: 0 });
    for (let i = 0; i < 3; i++) insertDecision(db, { diverged: 1 });
    // Second 5: 4 successes, 1 divergence
    for (let i = 0; i < 4; i++) insertDecision(db, { diverged: 0 });
    for (let i = 0; i < 1; i++) insertDecision(db, { diverged: 1 });

    const metrics = collector.computeLearningMetrics();
    // first half rate = 2/5 = 0.4, second half rate = 4/5 = 0.8
    expect(metrics.velocity).toBeCloseTo(0.4, 5);
  });

  it('routing.health maps: >0.7 healthy, >0.5 learning, else needs-data', () => {
    // 80% accuracy -> healthy
    for (let i = 0; i < 8; i++) insertDecision(db, { diverged: 0 });
    for (let i = 0; i < 2; i++) insertDecision(db, { diverged: 1 });
    expect(collector.computeLearningMetrics().health).toBe('healthy');
  });

  it('routing.health returns learning when accuracy 50-70%', () => {
    for (let i = 0; i < 6; i++) insertDecision(db, { diverged: 0 });
    for (let i = 0; i < 4; i++) insertDecision(db, { diverged: 1 });
    expect(collector.computeLearningMetrics().health).toBe('learning');
  });

  it('agents.performance returns null per basis when < 10 runs', () => {
    for (let i = 0; i < 5; i++) insertDecision(db, { diverged: 0, basis: 'heuristic' });
    const metrics = collector.computeLearningMetrics();
    // Groups by routing basis (proxy for agent type per ADR-010 single-agent-first)
    expect(metrics.agentPerformance['heuristic']).toBeNull();
  });

  it('agents.performance computes per-basis rate when >= 10 runs', () => {
    for (let i = 0; i < 8; i++) insertDecision(db, { diverged: 0, basis: 'heuristic' });
    for (let i = 0; i < 2; i++) insertDecision(db, { diverged: 1, basis: 'heuristic' });
    const metrics = collector.computeLearningMetrics();
    expect(metrics.agentPerformance['heuristic']).toBe(0.8);
  });

  it('patterns.learned returns count from sona_patterns', () => {
    const metrics = collector.computeLearningMetrics();
    expect(metrics.patternsLearned).toBe(0);
  });

  it('overhead.tokens returns sum from stored metrics', () => {
    collector.recordMetric(1, 'overhead.tokens', 150);
    collector.recordMetric(1, 'overhead.tokens', 200);
    const metrics = collector.computeHarnessMetrics(1);
    expect(metrics.overheadTokens).toBe(350);
  });

  it('waste.misroutes returns diverged/total from routing_divergences', () => {
    db.db.prepare('INSERT INTO routing_divergences (session_id, recommended_model, actual_model, outcome) VALUES (?, ?, ?, ?)').run(1, 'opus', 'sonnet', 'success');
    db.db.prepare('INSERT INTO routing_divergences (session_id, recommended_model, actual_model, outcome) VALUES (?, ?, ?, ?)').run(1, 'sonnet', 'sonnet', 'success');
    const metrics = collector.computeHarnessMetrics(1);
    expect(metrics.wasteMisroutes).toBe(0.5);
  });

  it('recordMetric stores null for insufficient data (never fabricates)', () => {
    collector.recordMetric(1, 'routing.accuracy', null);
    const row = db.db.prepare("SELECT metric_value FROM harness_metrics WHERE metric_name = 'routing.accuracy'").get() as { metric_value: number | null };
    expect(row.metric_value).toBeNull();
  });

  it('recordSessionSummary persists all 10 metrics to harness_metrics', () => {
    // Seed some data
    for (let i = 0; i < 10; i++) insertDecision(db, { diverged: 0 });
    collector.recordMetric(1, 'overhead.tokens', 100);

    collector.recordSessionSummary(1);

    const rows = db.db.prepare("SELECT DISTINCT metric_name FROM harness_metrics WHERE session_id = 1").all() as Array<{ metric_name: string }>;
    const names = rows.map(r => r.metric_name);
    expect(names).toContain('routing.accuracy');
    expect(names).toContain('routing.velocity');
    expect(names).toContain('routing.health');
    expect(names).toContain('patterns.learned');
    expect(names).toContain('overhead.tokens');
    expect(names).toContain('waste.misroutes');
    expect(names).toContain('waste.duplicates');
    expect(names).toContain('efficiency.findings_per_agent');
    expect(names).toContain('efficiency.findings_per_1k_tokens');
  });

  it('computeAll returns both learning and harness metrics', () => {
    const metrics = collector.computeAll();
    expect(metrics).toHaveProperty('learning');
    expect(metrics).toHaveProperty('harness');
    expect(metrics.learning).toHaveProperty('accuracy');
    expect(metrics.harness).toHaveProperty('overheadTokens');
  });
});

function insertDecision(db: HarnessDb, opts: { diverged: number; actual_model?: string; session_id?: number; basis?: string }) {
  // Map diverged to trajectory outcome: diverged=0 → success, diverged=1 → failure
  // This aligns with the M5 fix: accuracy uses trajectory outcome, not diverged flag.
  const outcome = opts.diverged === 0 ? 'success' : 'failure';
  const trajResult = db.db.prepare(
    'INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome) VALUES (?, ?, ?, ?, ?)'
  ).run(opts.session_id ?? 1, 'test task', opts.actual_model ?? 'sonnet', 0.8, outcome);
  const trajectoryId = Number(trajResult.lastInsertRowid);

  db.db.prepare(
    'INSERT INTO routing_decisions (trajectory_id, session_id, recommended_model, actual_model, quality, confidence, basis, diverged, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(trajectoryId, opts.session_id ?? 1, 'sonnet', opts.actual_model ?? 'sonnet', 0.75, 0.8, opts.basis ?? 'test', opts.diverged, Date.now());
}
