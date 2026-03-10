import { describe, it, expect } from 'vitest';
import { AccuracyGatedBreaker } from '../../src/resilience/accuracy-gated-breaker.js';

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
    // 5 successes + 5 failures = 50% accuracy → should trip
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
    // 20 successes, then 10 failures
    for (let i = 0; i < 20; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, false);
    // Window of last 10 = all failures = 0% → tripped
    expect(breaker.tripped).toBe(true);
  });

  it('default config matches ADR-007 spec', () => {
    const breaker = new AccuracyGatedBreaker();
    // Warmup with 20 decisions
    for (let i = 0; i < 20; i++) breaker.recordDecision(true, true);
    expect(breaker.getLearnedAccuracy()).not.toBeNull();
    expect(breaker.tripped).toBe(false);
  });
});
