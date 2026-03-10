import { describe, it, expect, vi } from 'vitest';
import { WasmTransformEngine } from '../../src/routing/wasm-transform.js';
import type { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';

function createMockAccelerator(hasWasm: boolean): NativeAccelerator {
  return {
    getNativeModule: vi.fn().mockReturnValue(hasWasm ? { transform: vi.fn() } : null),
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

describe('WasmTransformEngine', () => {
  describe('JS fallback (no WASM)', () => {
    it('performs simple text replacement', () => {
      const engine = new WasmTransformEngine(createMockAccelerator(false));

      const result = engine.transform({
        type: 'replace',
        input: 'hello world',
        search: 'world',
        replacement: 'universe',
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toBe('hello universe');
        expect(result.wasmUsed).toBe(false);
      }
    });

    it('performs line insertion', () => {
      const engine = new WasmTransformEngine(createMockAccelerator(false));
      const input = 'line1\nline2\nline3';

      const result = engine.transform({
        type: 'insert-line',
        input,
        lineNumber: 2,
        content: 'inserted',
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toBe('line1\ninserted\nline2\nline3');
        expect(result.wasmUsed).toBe(false);
      }
    });

    it('performs line deletion', () => {
      const engine = new WasmTransformEngine(createMockAccelerator(false));
      const input = 'line1\nline2\nline3';

      const result = engine.transform({
        type: 'delete-line',
        input,
        lineNumber: 2,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toBe('line1\nline3');
        expect(result.wasmUsed).toBe(false);
      }
    });

    it('handles replace with no match gracefully', () => {
      const engine = new WasmTransformEngine(createMockAccelerator(false));

      const result = engine.transform({
        type: 'replace',
        input: 'hello world',
        search: 'notfound',
        replacement: 'x',
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toBe('hello world');
      }
    });

    it('handles out-of-bounds line insertion', () => {
      const engine = new WasmTransformEngine(createMockAccelerator(false));

      const result = engine.transform({
        type: 'insert-line',
        input: 'line1\nline2',
        lineNumber: 100,
        content: 'appended',
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('appended');
      }
    });

    it('handles out-of-bounds line deletion', () => {
      const engine = new WasmTransformEngine(createMockAccelerator(false));

      const result = engine.transform({
        type: 'delete-line',
        input: 'line1\nline2',
        lineNumber: 100,
      });

      // Out-of-bounds deletion returns input unchanged
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toBe('line1\nline2');
      }
    });
  });

  describe('WASM path', () => {
    it('falls back to JS when WASM module is not available', () => {
      const engine = new WasmTransformEngine(createMockAccelerator(false));

      const result = engine.transform({
        type: 'replace',
        input: 'foo bar',
        search: 'foo',
        replacement: 'baz',
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.wasmUsed).toBe(false);
        expect(result.output).toBe('baz bar');
      }
    });
  });

  describe('latency', () => {
    it('completes transform within 50ms', () => {
      const engine = new WasmTransformEngine(createMockAccelerator(false));
      const largeInput = 'line\n'.repeat(1000);

      const start = performance.now();
      const result = engine.transform({
        type: 'replace',
        input: largeInput,
        search: 'line',
        replacement: 'updated-line',
      });
      const elapsed = performance.now() - start;

      expect(result.ok).toBe(true);
      expect(elapsed).toBeLessThan(50);
    });
  });

  describe('error handling', () => {
    it('returns error result for unknown transform type', () => {
      const engine = new WasmTransformEngine(createMockAccelerator(false));

      const result = engine.transform({
        type: 'unknown-type' as 'replace',
        input: 'test',
        search: 'a',
        replacement: 'b',
      });

      expect(result.ok).toBe(false);
    });
  });
});
