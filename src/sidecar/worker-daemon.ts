/**
 * WorkerDaemon — Background worker for periodic SONA consolidation (ADR-003, ADR-001).
 *
 * Runs on a configurable interval (default: 5 minutes).
 * Each tick:
 *   1. Check staggering conditions (skip if requests in-flight or degradation too low)
 *   2. Call sona.tick() for background K-means++ pattern extraction
 *   3. Invoke onConsolidation callback (for pattern registration / persistence)
 *
 * Error isolation: all errors during consolidation are caught and logged to stderr.
 * Worker failure never crashes the sidecar.
 */

import { DegradationLevel, type SonaEngineLike } from '../shared/types.js';

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const MIN_HEALTH_LEVEL = DegradationLevel.Learning; // Level 3: need at least router + SONA

/** Dependencies injected into WorkerDaemon — all via function getters for live values. */
export interface WorkerDaemonDeps {
  /** Get the current SONA engine (may be null if unavailable). */
  readonly getSonaEngine: () => SonaEngineLike | null;
  /** Get current degradation level. */
  readonly getHealthLevel: () => DegradationLevel;
  /** Get count of in-flight routing requests (for staggered scheduling). */
  readonly getInFlightCount: () => number;
  /** Called after a successful consolidation tick. */
  readonly onConsolidation?: () => void;
}

export interface WorkerDaemonOptions {
  /** Consolidation interval in milliseconds. Default: 5 minutes. */
  readonly intervalMs?: number;
}

export class WorkerDaemon {
  private readonly deps: WorkerDaemonDeps;
  private readonly intervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private _running = false;

  constructor(deps: WorkerDaemonDeps, options?: WorkerDaemonOptions) {
    this.deps = deps;
    this.intervalMs = options?.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  get isRunning(): boolean {
    return this._running;
  }

  /** Start the periodic consolidation worker. Idempotent. */
  start(): void {
    if (this._running) return;
    this._running = true;
    this.timer = setInterval(() => this.runCycle(), this.intervalMs);
  }

  /** Stop the worker and flush pending SONA state. Idempotent. */
  stop(): void {
    if (!this._running) return;
    this._running = false;

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    // Graceful shutdown: flush via forceLearn + flush (ADR-003 shutdown steps)
    const sona = this.deps.getSonaEngine();
    if (sona) {
      try { sona.forceLearn(); } catch { /* best-effort */ }
      try { sona.flush?.(); } catch { /* best-effort */ }
    }
  }

  /**
   * Run a single consolidation cycle immediately (for testing / manual trigger).
   * Bypasses staggering checks.
   */
  consolidateNow(): void {
    const sona = this.deps.getSonaEngine();
    if (!sona) return;

    try {
      sona.tick();
      this.deps.onConsolidation?.();
    } catch (e) {
      process.stderr.write(JSON.stringify({
        event: 'worker_consolidation_error',
        error: (e as Error).message,
        timestamp: new Date().toISOString(),
      }) + '\n');
    }
  }

  /** Internal: periodic cycle with staggering checks. */
  private runCycle(): void {
    try {
      const sona = this.deps.getSonaEngine();
      if (!sona) return;

      // Staggered scheduling: skip if requests are in-flight (ADR-001)
      const inFlight = this.deps.getInFlightCount();
      if (inFlight > 0) return;

      // Skip if degradation level is too low (system too degraded for consolidation)
      const level = this.deps.getHealthLevel();
      if (level < MIN_HEALTH_LEVEL) return;

      sona.tick();
      this.deps.onConsolidation?.();
    } catch (e) {
      // Error isolation: log but never propagate (ADR-007)
      process.stderr.write(JSON.stringify({
        event: 'worker_consolidation_error',
        error: (e as Error).message,
        timestamp: new Date().toISOString(),
      }) + '\n');
    }
  }
}
