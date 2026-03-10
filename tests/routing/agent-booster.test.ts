import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentBooster, type MetricsRecorderLike } from '../../src/routing/agent-booster.js';
import { TrivialEditDetector } from '../../src/routing/trivial-edit-detector.js';
import { WasmTransformEngine } from '../../src/routing/wasm-transform.js';
import type { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';

function createMockAccelerator(): NativeAccelerator {
  return {
    getNativeModule: vi.fn().mockReturnValue(null),
    initialize: vi.fn(),
    level: 1,
    initialized: true,
    released: false,
    getCapabilities: vi.fn().mockReturnValue([]),
    getNativeModules: vi.fn().mockReturnValue([]),
    getMissingModules: vi.fn().mockReturnValue([]),
    releaseMemory: vi.fn(),
  } as unknown as NativeAccelerator;
}

function createMockMetrics(): MetricsRecorderLike {
  return {
    recordMetric: vi.fn(),
  };
}

describe('AgentBooster', () => {
  let booster: AgentBooster;
  let metrics: MetricsRecorderLike;

  beforeEach(() => {
    const accelerator = createMockAccelerator();
    const detector = new TrivialEditDetector();
    const transformer = new WasmTransformEngine(accelerator);
    metrics = createMockMetrics();
    booster = new AgentBooster(detector, transformer, metrics);
  });

  describe('trivial edit bypass', () => {
    it('bypasses agent dispatch for trivial typo fix', () => {
      const result = booster.evaluate('fix typo in variable name "recieve"', {
        type: 'replace',
        input: 'const recieve = true;',
        search: 'recieve',
        replacement: 'receive',
      });

      expect(result.bypassed).toBe(true);
      expect(result.editType).toBe('typo-fix');
      expect(result.output).toBe('const receive = true;');
    });

    it('bypasses for comment addition with line insert', () => {
      const result = booster.evaluate('add comment explaining the function', {
        type: 'insert-line',
        input: 'function foo() {\n  return 1;\n}',
        lineNumber: 1,
        content: '// Returns the default value',
      });

      expect(result.bypassed).toBe(true);
      expect(result.editType).toBe('comment-add');
      expect(result.output).toContain('// Returns the default value');
    });

    it('bypasses for removing unused imports', () => {
      const result = booster.evaluate('remove unused import of lodash', {
        type: 'delete-line',
        input: "import lodash from 'lodash';\nimport { useState } from 'react';",
        lineNumber: 1,
      });

      expect(result.bypassed).toBe(true);
      expect(result.editType).toBe('remove-unused');
    });
  });

  describe('non-trivial tasks fall through', () => {
    it('does not bypass complex feature implementation', () => {
      const result = booster.evaluate('implement user authentication with JWT tokens');
      expect(result.bypassed).toBe(false);
      expect(result.output).toBeUndefined();
    });

    it('does not bypass when no transform is provided for trivial edit', () => {
      // Detected as trivial but no transform provided — fall through
      const result = booster.evaluate('fix typo in variable name');
      expect(result.bypassed).toBe(false);
    });
  });

  describe('fail-open behavior', () => {
    it('falls through to agent dispatch when transform fails', () => {
      // Force a transform failure by passing an invalid transform type
      const result = booster.evaluate('fix typo in code', {
        type: 'unknown' as 'replace',
        input: 'test',
        search: 'a',
        replacement: 'b',
      });

      expect(result.bypassed).toBe(false);
    });
  });

  describe('metrics recording', () => {
    it('records bypass metric when trivial edit is bypassed', () => {
      booster.evaluate('fix typo recieve', {
        type: 'replace',
        input: 'recieve',
        search: 'recieve',
        replacement: 'receive',
      });

      expect(metrics.recordMetric).toHaveBeenCalledWith(
        null,
        'booster.bypass',
        1,
        expect.objectContaining({ editType: 'typo-fix' }),
      );
    });

    it('records non-bypass metric for non-trivial tasks', () => {
      booster.evaluate('implement authentication system');

      expect(metrics.recordMetric).toHaveBeenCalledWith(
        null,
        'booster.bypass',
        0,
        expect.objectContaining({ editType: 'none' }),
      );
    });

    it('records transform failure metric', () => {
      booster.evaluate('fix typo in code', {
        type: 'unknown' as 'replace',
        input: 'test',
        search: 'a',
        replacement: 'b',
      });

      expect(metrics.recordMetric).toHaveBeenCalledWith(
        null,
        'booster.bypass',
        0,
        expect.objectContaining({ reason: expect.stringContaining('transform_failed') }),
      );
    });
  });

  describe('getStats', () => {
    it('tracks bypass and fallthrough counts', () => {
      booster.evaluate('fix typo recieve', {
        type: 'replace', input: 'recieve', search: 'recieve', replacement: 'receive',
      });
      booster.evaluate('implement auth system');
      booster.evaluate('rename variable x to count', {
        type: 'replace', input: 'let x = 0;', search: 'x', replacement: 'count',
      });

      const stats = booster.getStats();
      expect(stats.totalEvaluations).toBe(3);
      expect(stats.bypassed).toBe(2);
      expect(stats.fellThrough).toBe(1);
    });
  });
});
