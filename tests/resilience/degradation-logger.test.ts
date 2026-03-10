import { describe, it, expect } from 'vitest';
import { DegradationLogger, type DegradationEvent } from '../../src/resilience/degradation-logger.js';

describe('DegradationLogger', () => {
  it('formats event as structured JSON', () => {
    const logger = new DegradationLogger();
    const event: DegradationEvent = {
      event: 'degradation_change',
      from: 4,
      to: 3,
      reason: 'sona_circuit_open',
    };
    const output = logger.format(event);
    const parsed = JSON.parse(output);
    expect(parsed.event).toBe('degradation_change');
    expect(parsed.from).toBe(4);
    expect(parsed.to).toBe(3);
    expect(parsed.reason).toBe('sona_circuit_open');
    expect(typeof parsed.ts).toBe('number');
    expect(parsed.ts).toBeGreaterThan(1_000_000_000);
  });

  it('logs to captured output', () => {
    const captured: string[] = [];
    const logger = new DegradationLogger((msg) => captured.push(msg));
    logger.log({
      event: 'routing_circuit_open',
      from: 3,
      to: 2,
      reason: 'accuracy_below_threshold',
    });
    expect(captured.length).toBe(1);
    expect(JSON.parse(captured[0]!).event).toBe('routing_circuit_open');
  });

  it('tracks event history', () => {
    const logger = new DegradationLogger(() => {});
    logger.log({ event: 'degradation_change', from: 4, to: 3, reason: 'test1' });
    logger.log({ event: 'degradation_change', from: 3, to: 2, reason: 'test2' });
    expect(logger.getHistory().length).toBe(2);
  });

  it('caps history at 1000 events with oldest-first eviction (#75)', () => {
    const logger = new DegradationLogger(() => {});
    for (let i = 0; i < 1050; i++) {
      logger.log({ event: 'degradation_change', from: 4, to: 3, reason: `event-${i}` });
    }
    const history = logger.getHistory();
    expect(history.length).toBe(1000);
    // Oldest events (0-49) should be evicted; event-50 is the oldest remaining
    expect(history[0].reason).toBe('event-50');
    expect(history[history.length - 1].reason).toBe('event-1049');
  });
});
