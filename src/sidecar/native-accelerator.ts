import { DegradationLevel, type NativeCapability } from '../shared/types.js';

/**
 * NativeAccelerator — composes @ruvector NAPI packages with JS fallbacks.
 * Uses Promise.allSettled to load all packages concurrently; each failure
 * degrades gracefully to a JS fallback (ADR-001).
 */

interface NativeModules {
  router: unknown | null;
  sona: unknown | null;
  core: unknown | null;
  attention: unknown | null;
  gnn: unknown | null;
  graphNode: unknown | null;
  ruvllm: unknown | null;
  rvfWasm: unknown | null;
  rvfSimd: unknown | null;
  rvfVerify: unknown | null;
  rvfQuantization: unknown | null;
}

const PACKAGE_NAMES = [
  'router', 'sona', 'core', 'attention',
  'gnn', 'graphNode', 'ruvllm', 'rvfWasm',
  'rvfSimd', 'rvfVerify', 'rvfQuantization',
] as const;

const PACKAGE_MAP: Record<string, string> = {
  router: '@ruvector/router',
  sona: '@ruvector/sona',
  core: '@ruvector/core',
  attention: '@ruvector/attention',
  gnn: '@ruvector/gnn',
  graphNode: '@ruvector/graph-node',
  ruvllm: '@ruvector/ruvllm',
  rvfWasm: '@ruvector/rvf-wasm',
  rvfSimd: '@ruvector/rvf-wasm',
  rvfVerify: '@ruvector/rvf-wasm',
  rvfQuantization: '@ruvector/rvf-wasm',
};

export class NativeAccelerator {
  private readonly modules: NativeModules = {
    router: null, sona: null, core: null, attention: null,
    gnn: null, graphNode: null, ruvllm: null, rvfWasm: null,
    rvfSimd: null, rvfVerify: null, rvfQuantization: null,
  };
  private _level: DegradationLevel = DegradationLevel.Minimal;
  private _initialized = false;
  private _released = false;

  get level(): DegradationLevel { return this._level; }
  get initialized(): boolean { return this._initialized; }
  get released(): boolean { return this._released; }

  async initialize(): Promise<void> {
    const loaders = PACKAGE_NAMES.map(async (name) => {
      try {
        const mod = await import(PACKAGE_MAP[name]!);
        return { name, mod: mod.default ?? mod };
      } catch {
        return { name, mod: null };
      }
    });

    const results = await Promise.allSettled(loaders);
    let nativeCount = 0;

    for (const result of results) {
      if (result.status === 'fulfilled' && result.value.mod !== null) {
        (this.modules as unknown as Record<string, unknown>)[result.value.name] = result.value.mod;
        nativeCount++;
      }
    }

    this._level = this.computeLevel(nativeCount);
    this._initialized = true;
  }

  private computeLevel(nativeCount: number): DegradationLevel {
    if (nativeCount === 11) return DegradationLevel.Full;
    if (nativeCount >= 6) return DegradationLevel.Learning;
    if (nativeCount >= 1) return DegradationLevel.Static;
    return DegradationLevel.Minimal;
  }

  getCapabilities(): ReadonlyArray<NativeCapability> {
    return PACKAGE_NAMES.map((name) => ({
      name,
      available: this.modules[name] !== null,
      native: this.modules[name] !== null,
      module: this.modules[name] ?? undefined,
    }));
  }

  getNativeModules(): ReadonlyArray<string> {
    return PACKAGE_NAMES.filter((name) => this.modules[name] !== null);
  }

  getMissingModules(): ReadonlyArray<string> {
    return PACKAGE_NAMES.filter((name) => this.modules[name] === null);
  }

  getNativeModule<T = unknown>(name: keyof NativeModules): T | null {
    return (this.modules[name] as T) ?? null;
  }

  /**
   * Release all native module references for sleep/memory reduction (ADR-001 Sleep, ADR-005 Auto-Sleep).
   * Modules will be lazy-reloaded on next initialize() call.
   */
  releaseMemory(): void {
    for (const key of PACKAGE_NAMES) {
      (this.modules as unknown as Record<string, unknown>)[key] = null;
    }
    this._level = DegradationLevel.Minimal;
    this._initialized = false;
    this._released = true;
  }
}
