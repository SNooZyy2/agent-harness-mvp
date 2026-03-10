import { describe, it, expect } from 'vitest';
import { AccuracyGatedBreaker } from '../../src/resilience/accuracy-gated-breaker.js';
import { DegradationLogger } from '../../src/resilience/degradation-logger.js';

describe('AccuracyGatedBreaker (ADR-007 K34)', () => {
  it('returns null accuracy during warmup period (< 20 decisions)', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 20 });
    for (let i = 0; i < 19; i++) {
      breaker.recordDecision(true, true);
    }
    expect(breaker.getLearnedAccuracy()).toBeNull();
    expect(breaker.shouldUseLearnedRouting()).toBe(true);
  });

  it('computes accuracy after warmup', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10 });
    for (let i = 0; i < 8; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 2; i++) breaker.recordDecision(true, false);
    expect(breaker.getLearnedAccuracy()).toBe(0.8);
  });

  it('trips at 60% accuracy threshold', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 });
    for (let i = 0; i < 5; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 5; i++) breaker.recordDecision(true, false);
    expect(breaker.tripped).toBe(true);
    expect(breaker.getLearnedAccuracy()).toBe(0.5);
  });

  it('does not trip above threshold', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 });
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, false);
    expect(breaker.tripped).toBe(false);
  });

  it('blocks learned routing when tripped (before cooldown)', () => {
    const breaker = new AccuracyGatedBreaker({
      warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60, cooldownMs: 300_000,
    });
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false);
    expect(breaker.tripped).toBe(true);
    expect(breaker.shouldUseLearnedRouting()).toBe(false);
  });

  it('recovers when accuracy improves above threshold', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 });
    // Trip it
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false);
    expect(breaker.tripped).toBe(true);
    // Add enough successes to push window above 60%
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true);
    expect(breaker.tripped).toBe(false);
  });

  it('uses sliding window of configured size', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 });
    for (let i = 0; i < 20; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, false);
    expect(breaker.tripped).toBe(true);
  });

  it('default config matches ADR-007 spec', () => {
    const breaker = new AccuracyGatedBreaker();
    for (let i = 0; i < 20; i++) breaker.recordDecision(true, true);
    expect(breaker.getLearnedAccuracy()).not.toBeNull();
    expect(breaker.tripped).toBe(false);
  });

  // --- Workflow-aware tests (B7) ---

  it('tracks accuracy separately per workflow prefix', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 });
    // Research: all successes
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true, 'research');
    // Coding: mostly failures
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true, 'coding');
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false, 'coding');

    expect(breaker.getLearnedAccuracy('research')).toBe(1.0);
    expect(breaker.getLearnedAccuracy('coding')).toBe(0.3);
  });

  it('trips breaker for one workflow while keeping another active', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 });
    // Research: all successes
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true, 'research');
    // Coding: mostly failures -> trips
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true, 'coding');
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false, 'coding');

    expect(breaker.isTripped('coding')).toBe(true);
    expect(breaker.isTripped('research')).toBe(false);
  });

  it('shouldUseLearnedRouting returns false for tripped workflow, true for non-tripped', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60, cooldownMs: 300_000 });
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true, 'research');
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true, 'coding');
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false, 'coding');

    expect(breaker.shouldUseLearnedRouting('research')).toBe(true);
    expect(breaker.shouldUseLearnedRouting('coding')).toBe(false);
  });

  it('global accuracy (no prefix) still works for backward compatibility', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10 });
    for (let i = 0; i < 8; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 2; i++) breaker.recordDecision(true, false);
    expect(breaker.getLearnedAccuracy()).toBe(0.8);
    expect(breaker.tripped).toBe(false);
  });

  it('recovery per-workflow after accuracy improves', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 });
    // Trip coding
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true, 'coding');
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false, 'coding');
    expect(breaker.isTripped('coding')).toBe(true);

    // Recover coding with successes
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true, 'coding');
    expect(breaker.isTripped('coding')).toBe(false);
  });

  it('getTrippedWorkflows returns only tripped workflow names', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 });
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true, 'research');
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true, 'coding');
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false, 'coding');

    const tripped = breaker.getTrippedWorkflows();
    expect(tripped).toContain('coding');
    expect(tripped).not.toContain('research');
  });

  it('trips research breaker while coding stays closed', () => {
    const breaker = new AccuracyGatedBreaker({ warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 });
    // Coding: all successes
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true, 'coding');
    // Research: mostly failures -> trips
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true, 'research');
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false, 'research');

    expect(breaker.isTripped('research')).toBe(true);
    expect(breaker.isTripped('coding')).toBe(false);
  });

  it('shouldUseLearnedRouting probes at baseline rate for tripped workflow after cooldown', async () => {
    const breaker = new AccuracyGatedBreaker({
      warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60,
      cooldownMs: 5, // 5ms cooldown for test
      baselineProbeRate: 0.10,
    });
    // Trip coding
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true, 'coding');
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false, 'coding');
    expect(breaker.isTripped('coding')).toBe(true);

    // During cooldown, should always return false
    expect(breaker.shouldUseLearnedRouting('coding')).toBe(false);

    // Wait past cooldown
    await new Promise(resolve => setTimeout(resolve, 10));

    // After cooldown, probe at baseline rate — sample many times
    let probeCount = 0;
    for (let i = 0; i < 200; i++) {
      if (breaker.shouldUseLearnedRouting('coding')) probeCount++;
    }
    // With 10% rate over 200 attempts, expect at least 1 and fewer than 100
    expect(probeCount).toBeGreaterThan(0);
    expect(probeCount).toBeLessThan(100);

    // Research should always return true (not tripped)
    expect(breaker.shouldUseLearnedRouting('research')).toBe(true);
  });

  it('emits circuit events via DegradationLogger instead of raw stderr (#79)', () => {
    const captured: string[] = [];
    const logger = new DegradationLogger((msg) => captured.push(msg));
    const breaker = new AccuracyGatedBreaker(
      { warmupPeriod: 5, windowSize: 10, accuracyThreshold: 0.60 },
      logger,
    );
    // Trip it
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false);
    expect(breaker.tripped).toBe(true);
    expect(captured.length).toBeGreaterThanOrEqual(1);
    const event = JSON.parse(captured[captured.length - 1]);
    expect(event.event).toBe('routing_circuit_open');
    expect(event.ts).toBeGreaterThan(1_000_000_000);

    // Recover it
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true);
    expect(breaker.tripped).toBe(false);
    const closeEvent = JSON.parse(captured[captured.length - 1]);
    expect(closeEvent.event).toBe('routing_circuit_closed');
  });
});
