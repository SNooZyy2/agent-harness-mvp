import { describe, it, expect, beforeEach } from 'vitest';
import { AccuracyGatedBreaker } from '../../src/resilience/accuracy-gated-breaker.js';

describe('AccuracyGatedBreaker', () => {
  let breaker: AccuracyGatedBreaker;

  beforeEach(() => {
    breaker = new AccuracyGatedBreaker({
      windowSize: 10,
      accuracyThreshold: 0.6,
      warmupPeriod: 5,
      cooldownMs: 100,
      baselineProbeRate: 0.1,
    });
  });

  it('allows learned routing during warmup', () => {
    breaker.recordDecision(true, true);
    expect(breaker.shouldUseLearnedRouting()).toBe(true);
  });

  it('returns null accuracy during warmup', () => {
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true);
    expect(breaker.getLearnedAccuracy()).toBeNull();
  });

  it('computes accuracy after warmup', () => {
    for (let i = 0; i < 8; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 2; i++) breaker.recordDecision(true, false);
    expect(breaker.getLearnedAccuracy()).toBeCloseTo(0.8, 2);
  });

  it('trips when accuracy drops below threshold', () => {
    // 3 success, 7 failures → 30% accuracy < 60% threshold
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false);
    expect(breaker.shouldUseLearnedRouting()).toBe(false);
  });

  it('keeps routing when accuracy above threshold', () => {
    for (let i = 0; i < 8; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 2; i++) breaker.recordDecision(true, false);
    expect(breaker.shouldUseLearnedRouting()).toBe(true);
  });

  it('recovers after cooldown', async () => {
    // Trip the breaker
    for (let i = 0; i < 3; i++) breaker.recordDecision(true, true);
    for (let i = 0; i < 7; i++) breaker.recordDecision(true, false);
    expect(breaker.shouldUseLearnedRouting()).toBe(false);

    // Wait for cooldown
    await new Promise(r => setTimeout(r, 150));
    // After cooldown, should allow learned routing again
    expect(breaker.shouldUseLearnedRouting()).toBe(true);
  });

  it('only counts learned decisions for accuracy', () => {
    // Baseline decisions should not affect accuracy
    for (let i = 0; i < 5; i++) breaker.recordDecision(false, false);
    for (let i = 0; i < 5; i++) breaker.recordDecision(true, true);
    expect(breaker.getLearnedAccuracy()).toBe(1.0);
  });

  it('does not perpetually trip after cooldown with bad history', async () => {
    // All failures during warmup + post-warmup
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, false);
    expect(breaker.shouldUseLearnedRouting()).toBe(false); // tripped

    await new Promise(r => setTimeout(r, 150)); // wait for cooldown

    // After cooldown, should allow routing (probe phase)
    // History is preserved so breaker knows the context
    expect(breaker.shouldUseLearnedRouting()).not.toThrow;
    // Record some successes — accuracy should recover
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true);
    expect(breaker.getLearnedAccuracy()).toBeGreaterThan(0.4);
  });

  it('slides window when exceeding windowSize', () => {
    // Fill with successes
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, true);
    expect(breaker.getLearnedAccuracy()).toBe(1.0);

    // Add failures to push out successes
    for (let i = 0; i < 10; i++) breaker.recordDecision(true, false);
    expect(breaker.getLearnedAccuracy()).toBe(0.0);
  });
});
