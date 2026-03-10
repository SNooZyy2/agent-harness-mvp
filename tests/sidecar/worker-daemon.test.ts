import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { WorkerDaemon, type WorkerDaemonDeps } from '../../src/sidecar/worker-daemon.js';
import { DegradationLevel, type SonaEngineLike } from '../../src/shared/types.js';

/** Minimal mock for SonaEngineLike */
function createMockSona(): SonaEngineLike {
  return {
    beginTrajectory: vi.fn().mockReturnValue(1),
    endTrajectory: vi.fn(),
    tick: vi.fn(),
    forceLearn: vi.fn(),
    flush: vi.fn(),
    getStats: vi.fn().mockReturnValue('{}'),
    getPatterns: vi.fn().mockReturnValue([]),
    isEnabled: vi.fn().mockReturnValue(true),
  };
}

function createDeps(overrides?: Partial<WorkerDaemonDeps>): WorkerDaemonDeps {
  return {
    getSonaEngine: () => createMockSona(),
    getHealthLevel: () => DegradationLevel.Full,
    getInFlightCount: () => 0,
    onConsolidation: vi.fn(),
    ...overrides,
  };
}

describe('WorkerDaemon', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls tick on configurable interval', async () => {
    const sona = createMockSona();
    const deps = createDeps({
      getSonaEngine: () => sona,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    expect(sona.tick).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(sona.tick).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(sona.tick).toHaveBeenCalledTimes(2);

    worker.stop();
  });

  it('uses default 5 minute interval when not configured', () => {
    const sona = createMockSona();
    const deps = createDeps({
      getSonaEngine: () => sona,
    });
    const worker = new WorkerDaemon(deps);

    worker.start();

    // Should not have ticked before 5 minutes
    vi.advanceTimersByTime(4 * 60 * 1000);
    expect(sona.tick).not.toHaveBeenCalled();

    // Should tick at 5 minutes
    vi.advanceTimersByTime(60 * 1000);
    expect(sona.tick).toHaveBeenCalledTimes(1);

    worker.stop();
  });

  it('skips consolidation when requests are in-flight', () => {
    const sona = createMockSona();
    const deps = createDeps({
      getSonaEngine: () => sona,
      getInFlightCount: () => 3, // 3 requests in-flight
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    vi.advanceTimersByTime(1000);

    // tick should NOT have been called — requests in-flight
    expect(sona.tick).not.toHaveBeenCalled();

    worker.stop();
  });

  it('resumes consolidation when no requests are in-flight', () => {
    const sona = createMockSona();
    let inFlightCount = 3;
    const deps = createDeps({
      getSonaEngine: () => sona,
      getInFlightCount: () => inFlightCount,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    vi.advanceTimersByTime(1000);
    expect(sona.tick).not.toHaveBeenCalled();

    // Clear in-flight requests
    inFlightCount = 0;
    vi.advanceTimersByTime(1000);
    expect(sona.tick).toHaveBeenCalledTimes(1);

    worker.stop();
  });

  it('graceful shutdown flushes via forceLearn', () => {
    const sona = createMockSona();
    const deps = createDeps({
      getSonaEngine: () => sona,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    worker.stop();

    expect(sona.forceLearn).toHaveBeenCalledTimes(1);
    expect(sona.flush).toHaveBeenCalledTimes(1);
  });

  it('worker failure is isolated and does not propagate', () => {
    const sona = createMockSona();
    (sona.tick as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('SONA tick exploded');
    });
    const deps = createDeps({
      getSonaEngine: () => sona,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();

    // Should not throw
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();

    // Worker should still be running (next tick still fires)
    (sona.tick as ReturnType<typeof vi.fn>).mockImplementation(() => {});
    vi.advanceTimersByTime(1000);
    expect(sona.tick).toHaveBeenCalledTimes(2);

    worker.stop();
  });

  it('skips consolidation when degradation level is below Learning (< 3)', () => {
    const sona = createMockSona();
    // DegradationLevel enum: Bypass=0, Minimal=1, Static=2, Learning=3, Full=4
    // Worker requires at least Learning (3) — skip if system is too degraded
    const deps = createDeps({
      getSonaEngine: () => sona,
      getHealthLevel: () => DegradationLevel.Static, // Level 2 — too degraded
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    vi.advanceTimersByTime(1000);

    expect(sona.tick).not.toHaveBeenCalled();

    worker.stop();
  });

  it('allows consolidation at Learning level (3) and above', () => {
    const sona = createMockSona();
    const deps = createDeps({
      getSonaEngine: () => sona,
      getHealthLevel: () => DegradationLevel.Learning, // Level 3
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    vi.advanceTimersByTime(1000);

    expect(sona.tick).toHaveBeenCalledTimes(1);

    worker.stop();
  });

  it('does nothing when SONA engine is unavailable', () => {
    const deps = createDeps({
      getSonaEngine: () => null,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    // Should not throw
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();

    worker.stop();
  });

  it('calls onConsolidation callback after successful tick', () => {
    const sona = createMockSona();
    const onConsolidation = vi.fn();
    const deps = createDeps({
      getSonaEngine: () => sona,
      onConsolidation,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    vi.advanceTimersByTime(1000);

    expect(onConsolidation).toHaveBeenCalledTimes(1);

    worker.stop();
  });

  it('does not call onConsolidation when tick is skipped', () => {
    const sona = createMockSona();
    const onConsolidation = vi.fn();
    const deps = createDeps({
      getSonaEngine: () => sona,
      getInFlightCount: () => 5, // in-flight, should skip
      onConsolidation,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    vi.advanceTimersByTime(1000);

    expect(onConsolidation).not.toHaveBeenCalled();

    worker.stop();
  });

  it('consolidation completes within 500ms budget', () => {
    vi.useRealTimers(); // Need real timers for perf measurement

    const sona = createMockSona();
    // Make tick do some work but stay fast
    (sona.tick as ReturnType<typeof vi.fn>).mockImplementation(() => {
      // Simulate some computation
      let sum = 0;
      for (let i = 0; i < 1000; i++) sum += i;
      return sum;
    });
    const deps = createDeps({
      getSonaEngine: () => sona,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 100_000 });

    const start = performance.now();
    // Directly call the consolidation method
    worker.consolidateNow();
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(500);
  });

  it('stop is idempotent — calling stop twice does not throw', () => {
    const sona = createMockSona();
    const deps = createDeps({
      getSonaEngine: () => sona,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    worker.stop();
    expect(() => worker.stop()).not.toThrow();

    // forceLearn should only be called once
    expect(sona.forceLearn).toHaveBeenCalledTimes(1);
  });

  it('start is idempotent — calling start twice does not create double intervals', () => {
    const sona = createMockSona();
    const deps = createDeps({
      getSonaEngine: () => sona,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    worker.start(); // second call should be no-op

    vi.advanceTimersByTime(1000);
    // Should only tick once, not twice
    expect(sona.tick).toHaveBeenCalledTimes(1);

    worker.stop();
  });

  it('forceLearn errors during stop are isolated', () => {
    const sona = createMockSona();
    (sona.forceLearn as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('forceLearn exploded');
    });
    const deps = createDeps({
      getSonaEngine: () => sona,
    });
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    worker.start();
    // Should not throw even though forceLearn throws
    expect(() => worker.stop()).not.toThrow();
  });

  it('exposes running state', () => {
    const deps = createDeps();
    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });

    expect(worker.isRunning).toBe(false);
    worker.start();
    expect(worker.isRunning).toBe(true);
    worker.stop();
    expect(worker.isRunning).toBe(false);
  });
});
