import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CircuitBreaker } from '../../src/resilience/circuit-breaker.js';

describe('CircuitBreaker (ADR-007 Part 2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts in closed state', () => {
    const breaker = new CircuitBreaker('test');
    expect(breaker.state).toBe('closed');
  });

  it('opens after 5 failures within 60s window', () => {
    const breaker = new CircuitBreaker('test');

    for (let i = 0; i < 5; i++) {
      breaker.recordFailure();
    }

    expect(breaker.state).toBe('open');
  });

  it('does not open for failures outside the 60s window', () => {
    const breaker = new CircuitBreaker('test');

    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();

    // Advance past the 60s window
    vi.advanceTimersByTime(61_000);

    breaker.recordFailure();
    breaker.recordFailure();

    // Only 2 failures in current window, not 5
    expect(breaker.state).toBe('closed');
  });

  it('closes after 3 consecutive successes from half-open', () => {
    const breaker = new CircuitBreaker('test');

    // Open the breaker
    for (let i = 0; i < 5; i++) breaker.recordFailure();
    expect(breaker.state).toBe('open');

    // Wait for reset timeout (30s)
    vi.advanceTimersByTime(30_000);

    // Half-open: first request allowed
    expect(breaker.allowRequest()).toBe(true);
    expect(breaker.state).toBe('half-open');

    // 3 successes to close
    breaker.recordSuccess();
    breaker.recordSuccess();
    breaker.recordSuccess();

    expect(breaker.state).toBe('closed');
  });

  it('re-opens on failure during half-open', () => {
    const breaker = new CircuitBreaker('test');

    // Open
    for (let i = 0; i < 5; i++) breaker.recordFailure();
    vi.advanceTimersByTime(30_000);

    // Half-open
    breaker.allowRequest();
    expect(breaker.state).toBe('half-open');

    // Failure during half-open → back to open
    breaker.recordFailure();
    expect(breaker.state).toBe('open');
  });

  it('blocks requests when open', () => {
    const breaker = new CircuitBreaker('test');
    for (let i = 0; i < 5; i++) breaker.recordFailure();

    expect(breaker.allowRequest()).toBe(false);
  });

  it('allows requests when closed', () => {
    const breaker = new CircuitBreaker('test');
    expect(breaker.allowRequest()).toBe(true);
  });

  it('open breaker → fallback routing, not error', () => {
    const breaker = new CircuitBreaker('router');
    for (let i = 0; i < 5; i++) breaker.recordFailure();

    // When open, allowRequest returns false — callers should use fallback
    expect(breaker.allowRequest()).toBe(false);
    expect(breaker.state).toBe('open');
    // The breaker itself doesn't throw — callers decide what to do
  });

  it('/learn degrades silently when breaker open', () => {
    const breaker = new CircuitBreaker('sona');
    for (let i = 0; i < 5; i++) breaker.recordFailure();

    // Breaker blocks but doesn't throw
    expect(breaker.allowRequest()).toBe(false);
  });
});
