import { describe, it, expect, beforeEach } from 'vitest';
import { AgentBooster, type MetricsRecorderLike } from '../../src/routing/agent-booster.js';
import { TrivialEditDetector } from '../../src/routing/trivial-edit-detector.js';
import { WasmTransformEngine } from '../../src/routing/wasm-transform.js';
import { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';

/**
 * Integration test: trivial edit detected -> transform applied -> metrics recorded.
 * Uses real NativeAccelerator (will use JS fallback since WASM not installed).
 */
describe('AgentBooster roundtrip integration', () => {
  let booster: AgentBooster;
  let metrics: MetricsRecorderLike;
  let recordedMetrics: Array<{ sessionId: number | null; name: string; value: number | null; metadata?: Record<string, unknown> }>;

  beforeEach(async () => {
    const accelerator = new NativeAccelerator();
    await accelerator.initialize();

    const detector = new TrivialEditDetector();
    const transformer = new WasmTransformEngine(accelerator);

    recordedMetrics = [];
    metrics = {
      recordMetric: (sessionId, name, value, metadata) => {
        recordedMetrics.push({ sessionId, name, value, metadata });
      },
    };

    booster = new AgentBooster(detector, transformer, metrics);
  });

  it('detects trivial edit, applies transform, and records metrics', () => {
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

    // 3. Metrics were recorded
    expect(recordedMetrics).toHaveLength(1);
    expect(recordedMetrics[0]!.name).toBe('booster.bypass');
    expect(recordedMetrics[0]!.value).toBe(1);
    expect(recordedMetrics[0]!.metadata).toEqual(expect.objectContaining({
      editType: 'typo-fix',
      wasmUsed: false,
    }));
  });

  it('non-trivial edit falls through with metrics', () => {
    const result = booster.evaluate('refactor the entire authentication module to use OAuth2');

    expect(result.bypassed).toBe(false);
    expect(result.output).toBeUndefined();

    expect(recordedMetrics).toHaveLength(1);
    expect(recordedMetrics[0]!.value).toBe(0);
  });

  it('handles full pipeline: detect -> transform -> verify correctness', () => {
    // Multi-line insert for adding a comment
    const code = 'function process() {\n  return data;\n}';
    const result = booster.evaluate('add comment to the process function', {
      type: 'insert-line',
      input: code,
      lineNumber: 1,
      content: '// Process the incoming data and return result',
    });

    expect(result.bypassed).toBe(true);
    expect(result.output).toContain('// Process the incoming data and return result');
    expect(result.output).toContain('function process()');

    const stats = booster.getStats();
    expect(stats.totalEvaluations).toBe(1);
    expect(stats.bypassed).toBe(1);
  });
});
