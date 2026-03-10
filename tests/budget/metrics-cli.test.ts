import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MetricsCli } from '../../src/budget/metrics-cli.js';
import { MetricsCollector } from '../../src/budget/metrics-collector.js';
import { openHarnessDb } from '../../src/shared/db.js';

describe('MetricsCli', () => {
  let harnessDb: ReturnType<typeof openHarnessDb>;
  let cli: MetricsCli;

  beforeEach(() => {
    harnessDb = openHarnessDb(':memory:');
    cli = new MetricsCli(new MetricsCollector(harnessDb));
  });

  afterEach(() => {
    harnessDb.close();
  });

  it('formats empty metrics without crashing', () => {
    const output = cli.formatSession(1);
    expect(output).toContain('routing.accuracy');
    expect(output).toContain('null');
  });

  it('formats metrics with real data', () => {
    for (let i = 0; i < 10; i++) {
      const trajResult = harnessDb.db.prepare(
        `INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome)
         VALUES (?, ?, ?, ?, ?)`
      ).run(1, `task-${i}`, 'claude-sonnet-4-6', 0.8, 'success');

      harnessDb.db.prepare(
        `INSERT INTO routing_decisions (trajectory_id, session_id, recommended_model, actual_model, confidence, diverged, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(trajResult.lastInsertRowid, 1, 'claude-sonnet-4-6', 'claude-sonnet-4-6', 0.9, 0, Date.now());
    }
    harnessDb.db.prepare(
      'INSERT INTO harness_metrics (session_id, metric_name, metric_value) VALUES (?, ?, ?)'
    ).run(1, 'overhead.tokens', 650);

    const output = cli.formatSession(1);
    expect(output).toContain('1.00');    // routing accuracy (all non-diverged)
    expect(output).toContain('healthy');
    expect(output).toContain('650');     // overhead tokens
  });

  it('formats as key-value lines', () => {
    const output = cli.formatSession(1);
    const lines = output.split('\n').filter(l => l.trim());
    expect(lines.length).toBeGreaterThanOrEqual(5);
    for (const line of lines) {
      expect(line).toMatch(/\S+\s+\S+/);
    }
  });

  it('getSummary returns structured data', () => {
    const summary = cli.getSummary(1);
    expect(summary).toHaveProperty('learning');
    expect(summary).toHaveProperty('harness');
    expect(summary.learning).toHaveProperty('accuracy');
    expect(summary.learning).toHaveProperty('health');
    expect(summary.learning).toHaveProperty('patternsLearned');
  });
});
