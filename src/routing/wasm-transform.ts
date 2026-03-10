/**
 * WasmTransformEngine — WASM-based trivial edit transforms with JS fallback.
 *
 * Loads WASM module via NativeAccelerator pattern (try @ruvector/rvf-wasm, fall back to JS).
 * Transform types: simple text replacement, line insertion, line deletion.
 * Latency target: <50ms per transform (ADR-001 Agent Booster).
 */

import type { NativeAccelerator } from '../sidecar/native-accelerator.js';

export type TransformType = 'replace' | 'insert-line' | 'delete-line';

export interface TransformRequest {
  readonly type: TransformType;
  readonly input: string;
  /** For 'replace': the search string. */
  readonly search?: string;
  /** For 'replace': the replacement string. */
  readonly replacement?: string;
  /** For 'insert-line' / 'delete-line': 1-based line number. */
  readonly lineNumber?: number;
  /** For 'insert-line': the content to insert. */
  readonly content?: string;
}

export type TransformResult =
  | { readonly ok: true; readonly output: string; readonly wasmUsed: boolean; readonly durationMs: number }
  | { readonly ok: false; readonly error: string };

interface WasmTransformModule {
  transform(input: string, operation: string, params: Record<string, unknown>): string;
}

export class WasmTransformEngine {
  private readonly wasmModule: WasmTransformModule | null;

  constructor(accelerator: NativeAccelerator) {
    this.wasmModule = accelerator.getNativeModule<WasmTransformModule>('rvfWasm');
  }

  transform(request: TransformRequest): TransformResult {
    const start = performance.now();

    // Try WASM first
    if (this.wasmModule) {
      try {
        const output = this.wasmModule.transform(request.input, request.type, {
          search: request.search,
          replacement: request.replacement,
          lineNumber: request.lineNumber,
          content: request.content,
        });
        return {
          ok: true,
          output,
          wasmUsed: true,
          durationMs: performance.now() - start,
        };
      } catch {
        // WASM failed — fall through to JS fallback
      }
    }

    // JS fallback
    try {
      const output = this.jsFallback(request);
      return {
        ok: true,
        output,
        wasmUsed: false,
        durationMs: performance.now() - start,
      };
    } catch (e) {
      return {
        ok: false,
        error: (e as Error).message,
      };
    }
  }

  private jsFallback(request: TransformRequest): string {
    switch (request.type) {
      case 'replace':
        return this.jsReplace(request);
      case 'insert-line':
        return this.jsInsertLine(request);
      case 'delete-line':
        return this.jsDeleteLine(request);
      default:
        throw new Error(`Unknown transform type: ${request.type as string}`);
    }
  }

  private jsReplace(request: TransformRequest): string {
    const search = request.search ?? '';
    const replacement = request.replacement ?? '';
    if (!search) return request.input;

    // Replace all occurrences
    return request.input.split(search).join(replacement);
  }

  private jsInsertLine(request: TransformRequest): string {
    const lines = request.input.split('\n');
    const lineNum = request.lineNumber ?? 1;
    const content = request.content ?? '';

    // 1-based line number; clamp to valid range
    const idx = Math.max(0, Math.min(lineNum - 1, lines.length));
    lines.splice(idx, 0, content);
    return lines.join('\n');
  }

  private jsDeleteLine(request: TransformRequest): string {
    const lines = request.input.split('\n');
    const lineNum = request.lineNumber ?? 1;

    // 1-based line number
    const idx = lineNum - 1;
    if (idx < 0 || idx >= lines.length) return request.input;

    lines.splice(idx, 1);
    return lines.join('\n');
  }
}
