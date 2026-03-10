import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AgentBooster } from '../../src/routing/agent-booster.js';
import { TrivialEditDetector } from '../../src/routing/trivial-edit-detector.js';
import { WasmTransformEngine } from '../../src/routing/wasm-transform.js';
import { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';
import { MetricsCollector } from '../../src/budget/metrics-collector.js';
import { openHarnessDb, type HarnessDb } from '../../src/shared/db.js';

/**
 * Integration test: AgentBooster roundtrip with real SQLite persistence.
 *
 * Uses real NativeAccelerator (JS fallback), real MetricsCollector backed by
 * an in-memory SQLite DB, and real TrivialEditDetector + WasmTransformEngine.
 * Verifies cross-module wiring: detect → transform → metrics persisted to DB.
 */
describe('AgentBooster roundtrip integration (real DB)', () => {
  let db: HarnessDb;
  let booster: AgentBooster;
  let metricsCollector: MetricsCollector;

  beforeEach(async () => {
    db = openHarnessDb(':memory:');

    const accelerator = new NativeAccelerator();
    await accelerator.initialize();

    const detector = new TrivialEditDetector();
    const transformer = new WasmTransformEngine(accelerator);
    metricsCollector = new MetricsCollector(db);

    booster = new AgentBooster(detector, transformer, metricsCollector);
  });

  afterEach(() => {
    db.close();
  });

  it('detects trivial edit, applies transform, and persists metrics to DB', () => {
    const input = 'const recieve = getData();\nconst result = recieve + 1;';
    const result = booster.evaluate('fix typo recieve should be receive', {
      type: 'replace',
      input,
      search: 'recieve',
      replacement: 'receive',
    });

    // 1. Edit was detected as trivial and bypassed
    expect(result.bypassed).toBe(true);
    expect(result.editType).toBe('typo-fix');

    // 2. Transform was applied correctly
    expect(result.output).toBe('const receive = getData();\nconst result = receive + 1;');

    // 3. Metrics were persisted to real SQLite DB
    const rows = db.db.prepare(
      "SELECT * FROM harness_metrics WHERE metric_name = 'booster.bypass'"
    ).all() as Array<{ metric_value: number; metadata: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.metric_value).toBe(1);
    const metadata = JSON.parse(rows[0]!.metadata);
    expect(metadata.editType).toBe('typo-fix');
    expect(metadata.wasmUsed).toBe(false);
  });

  it('non-trivial edit falls through and persists zero-value metric to DB', () => {
    const result = booster.evaluate('refactor the entire authentication module to use OAuth2');

    expect(result.bypassed).toBe(false);
    expect(result.output).toBeUndefined();

    // Metric persisted with value=0
    const rows = db.db.prepare(
      "SELECT * FROM harness_metrics WHERE metric_name = 'booster.bypass'"
    ).all() as Array<{ metric_value: number }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.metric_value).toBe(0);
  });

  it('full pipeline: detect → transform → verify DB persistence across multiple evaluations', () => {
    // Evaluation 1: trivial (comment add)
    const code = 'function process() {\n  return data;\n}';
    const result1 = booster.evaluate('add comment to the process function', {
      type: 'insert-line',
      input: code,
      lineNumber: 1,
      content: '// Process the incoming data and return result',
    });
    expect(result1.bypassed).toBe(true);
    expect(result1.output).toContain('// Process the incoming data and return result');

    // Evaluation 2: non-trivial
    booster.evaluate('implement full OAuth2 flow');

    // Evaluation 3: trivial (rename)
    booster.evaluate('rename variable foo to bar', {
      type: 'replace',
      input: 'const foo = 1;',
      search: 'foo',
      replacement: 'bar',
    });

    // Verify all 3 metrics persisted in DB
    const allMetrics = db.db.prepare(
      "SELECT metric_value, metadata FROM harness_metrics WHERE metric_name = 'booster.bypass' ORDER BY id"
    ).all() as Array<{ metric_value: number; metadata: string | null }>;
    expect(allMetrics).toHaveLength(3);
    expect(allMetrics[0]!.metric_value).toBe(1); // comment-add bypassed
    expect(allMetrics[1]!.metric_value).toBe(0); // OAuth2 not trivial
    expect(allMetrics[2]!.metric_value).toBe(1); // rename bypassed

    // Stats reflect real counts
    const stats = booster.getStats();
    expect(stats.totalEvaluations).toBe(3);
    expect(stats.bypassed).toBe(2);
    expect(stats.fellThrough).toBe(1);
  });
});
