import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { WorkerDaemon, type WorkerDaemonDeps } from '../../src/sidecar/worker-daemon.js';
import { DegradationLevel, type SonaEngineLike, type LearnedPattern } from '../../src/shared/types.js';

/**
 * Integration test: Worker daemon consolidates patterns that become available for routing.
 *
 * This test verifies the full cycle:
 * 1. Worker daemon runs a consolidation tick
 * 2. SONA extracts patterns during tick
 * 3. onConsolidation callback is invoked (simulating pattern registration)
 * 4. Patterns are available for routing queries
 */
describe('WorkerDaemon integration — pattern consolidation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('consolidates patterns and makes them available for routing', () => {
    // Simulate SONA that produces patterns after tick()
    const patterns: LearnedPattern[] = [];
    const sona: SonaEngineLike = {
      beginTrajectory: vi.fn().mockReturnValue(1),
      endTrajectory: vi.fn(),
      tick: vi.fn().mockImplementation(() => {
        // After tick, patterns become available
        patterns.push({
          patternId: 1,
          centroid: new Float32Array([0.1, 0.2, 0.3]),
          confidence: 0.85,
          successCount: 5,
          label: 'test-pattern',
        });
      }),
      forceLearn: vi.fn(),
      flush: vi.fn(),
      getStats: vi.fn().mockReturnValue('{}'),
      getPatterns: vi.fn().mockImplementation(() => [...patterns]),
      isEnabled: vi.fn().mockReturnValue(true),
    };

    // Track patterns registered through the callback
    const registeredPatterns: LearnedPattern[][] = [];
    const onConsolidation = vi.fn().mockImplementation(() => {
      const extracted = sona.getPatterns();
      if (extracted.length > 0) {
        registeredPatterns.push(extracted);
      }
    });

    const deps: WorkerDaemonDeps = {
      getSonaEngine: () => sona,
      getHealthLevel: () => DegradationLevel.Full,
      getInFlightCount: () => 0,
      onConsolidation,
    };

    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });
    worker.start();

    // Trigger consolidation
    vi.advanceTimersByTime(1000);

    // Verify the full chain
    expect(sona.tick).toHaveBeenCalledTimes(1);
    expect(onConsolidation).toHaveBeenCalledTimes(1);

    // Patterns should now be available (via the callback pulling them)
    expect(registeredPatterns).toHaveLength(1);
    expect(registeredPatterns[0]).toHaveLength(1);
    expect(registeredPatterns[0]![0]!.label).toBe('test-pattern');
    expect(registeredPatterns[0]![0]!.confidence).toBe(0.85);

    worker.stop();
  });

  it('multiple consolidation cycles accumulate patterns', () => {
    let tickCount = 0;
    const patterns: LearnedPattern[] = [];
    const sona: SonaEngineLike = {
      beginTrajectory: vi.fn().mockReturnValue(1),
      endTrajectory: vi.fn(),
      tick: vi.fn().mockImplementation(() => {
        tickCount++;
        patterns.push({
          patternId: tickCount,
          centroid: new Float32Array([tickCount * 0.1]),
          confidence: 0.7 + tickCount * 0.05,
          successCount: tickCount,
          label: `pattern-${tickCount}`,
        });
      }),
      forceLearn: vi.fn(),
      flush: vi.fn(),
      getStats: vi.fn().mockReturnValue('{}'),
      getPatterns: vi.fn().mockImplementation(() => [...patterns]),
      isEnabled: vi.fn().mockReturnValue(true),
    };

    let totalPatternsRegistered = 0;
    const onConsolidation = vi.fn().mockImplementation(() => {
      totalPatternsRegistered = sona.getPatterns().length;
    });

    const deps: WorkerDaemonDeps = {
      getSonaEngine: () => sona,
      getHealthLevel: () => DegradationLevel.Full,
      getInFlightCount: () => 0,
      onConsolidation,
    };

    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });
    worker.start();

    // 3 consolidation cycles
    vi.advanceTimersByTime(3000);

    expect(sona.tick).toHaveBeenCalledTimes(3);
    expect(onConsolidation).toHaveBeenCalledTimes(3);
    expect(totalPatternsRegistered).toBe(3);

    worker.stop();
  });
});
