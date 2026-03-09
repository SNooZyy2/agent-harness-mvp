import { describe, it, expect, beforeEach } from 'vitest';
import { InFlightRegistry } from '../../src/routing/in-flight-registry.js';

describe('InFlightRegistry', () => {
  let registry: InFlightRegistry;

  beforeEach(() => {
    registry = new InFlightRegistry();
  });

  it('returns "dispatch" for a new work key', () => {
    const result = registry.check(1, 100, 'SURFACE');
    expect(result.action).toBe('dispatch');
  });

  it('returns "skip" when completed at equal depth', () => {
    registry.register(1, 100, 'SURFACE', 'agent-1');
    registry.complete('agent-1', 'completed');
    const result = registry.check(1, 100, 'SURFACE');
    expect(result.action).toBe('skip');
  });

  it('returns "skip" when completed at greater depth (DEEP >= SURFACE)', () => {
    registry.register(1, 100, 'DEEP', 'agent-1');
    registry.complete('agent-1', 'completed');
    const result = registry.check(1, 100, 'SURFACE');
    expect(result.action).toBe('skip');
  });

  it('returns "deepen" when completed at SURFACE but requesting DEEP', () => {
    registry.register(1, 100, 'SURFACE', 'agent-1');
    registry.complete('agent-1', 'completed');
    const result = registry.check(1, 100, 'DEEP');
    expect(result.action).toBe('deepen');
  });

  it('returns "queue" when work is in-flight', () => {
    registry.register(1, 100, 'SURFACE', 'agent-1');
    const result = registry.check(1, 100, 'SURFACE');
    expect(result.action).toBe('queue');
    expect(result.existingAgentId).toBe('agent-1');
  });

  it('allows dispatch after failed work', () => {
    registry.register(1, 100, 'SURFACE', 'agent-1');
    registry.complete('agent-1', 'failed');
    const result = registry.check(1, 100, 'SURFACE');
    expect(result.action).toBe('dispatch');
  });

  it('evicts entries older than TTL', () => {
    const shortTtl = new InFlightRegistry(50); // 50ms TTL
    shortTtl.register(1, 100, 'SURFACE', 'agent-1');
    shortTtl.complete('agent-1', 'completed');

    return new Promise<void>((resolve) => {
      setTimeout(() => {
        shortTtl.evictExpired();
        const result = shortTtl.check(1, 100, 'SURFACE');
        expect(result.action).toBe('dispatch');
        resolve();
      }, 60);
    });
  });

  it('returns correct agentId when both SURFACE and DEEP are in-flight', () => {
    registry.register(1, 100, 'SURFACE', 'agent-1');
    registry.register(1, 100, 'DEEP', 'agent-2');

    // Checking DEEP should return DEEP's agent, not SURFACE's
    const deepCheck = registry.check(1, 100, 'DEEP');
    expect(deepCheck.action).toBe('queue');
    expect(deepCheck.existingAgentId).toBe('agent-2');

    // Checking SURFACE should return SURFACE's agent
    const surfaceCheck = registry.check(1, 100, 'SURFACE');
    expect(surfaceCheck.action).toBe('queue');
    expect(surfaceCheck.existingAgentId).toBe('agent-1');
  });

  it('tracks in-flight count', () => {
    registry.register(1, 100, 'SURFACE', 'agent-1');
    registry.register(1, 200, 'DEEP', 'agent-2');
    expect(registry.getInFlightCount()).toBe(2);

    registry.complete('agent-1', 'completed');
    expect(registry.getInFlightCount()).toBe(1);
  });

  it('returns total entry count', () => {
    registry.register(1, 100, 'SURFACE', 'agent-1');
    registry.register(1, 200, 'DEEP', 'agent-2');
    registry.complete('agent-1', 'completed');
    expect(registry.size()).toBe(2);
  });
});
