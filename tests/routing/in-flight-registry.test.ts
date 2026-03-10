import { describe, it, expect } from 'vitest';
import { InFlightRegistry } from '../../src/routing/in-flight-registry.js';

describe('InFlightRegistry — D13 Layer 1 (ADR-004 Part 6)', () => {
  it('first registration returns dispatch', () => {
    const registry = new InFlightRegistry();
    expect(registry.checkAndRegister('s1', 'file.ts', 'SURFACE')).toBe('dispatch');
  });

  it('same-depth in-flight returns queue per ADR-004 D13', () => {
    const registry = new InFlightRegistry();
    registry.checkAndRegister('s1', 'file.ts', 'SURFACE');
    expect(registry.checkAndRegister('s1', 'file.ts', 'SURFACE')).toBe('queue');
  });

  it('deeper analysis returns deepen', () => {
    const registry = new InFlightRegistry();
    registry.checkAndRegister('s1', 'file.ts', 'SURFACE');
    expect(registry.checkAndRegister('s1', 'file.ts', 'DEEP')).toBe('deepen');
  });

  it('shallower analysis returns queue', () => {
    const registry = new InFlightRegistry();
    registry.checkAndRegister('s1', 'file.ts', 'DEEP');
    expect(registry.checkAndRegister('s1', 'file.ts', 'SURFACE')).toBe('queue');
  });

  it('different files are independent', () => {
    const registry = new InFlightRegistry();
    registry.checkAndRegister('s1', 'a.ts', 'SURFACE');
    expect(registry.checkAndRegister('s1', 'b.ts', 'SURFACE')).toBe('dispatch');
  });

  it('different sessions are independent', () => {
    const registry = new InFlightRegistry();
    registry.checkAndRegister('s1', 'file.ts', 'SURFACE');
    expect(registry.checkAndRegister('s2', 'file.ts', 'SURFACE')).toBe('dispatch');
  });

  it('complete marks entry with explicit status (ADR-004 D13)', () => {
    const registry = new InFlightRegistry();
    registry.checkAndRegister('s1', 'file.ts', 'SURFACE');
    expect(registry.complete('s1', 'file.ts', 'SURFACE')).toBe(true);
    // Completed at same depth → skip (not dispatch), per D13 spec
    expect(registry.checkAndRegister('s1', 'file.ts', 'SURFACE')).toBe('skip');
  });

  it('failed entry allows retry dispatch', () => {
    const registry = new InFlightRegistry();
    registry.checkAndRegister('s1', 'file.ts', 'SURFACE');
    expect(registry.complete('s1', 'file.ts', 'SURFACE', 'failed')).toBe(true);
    // Failed at same depth → allows retry
    expect(registry.checkAndRegister('s1', 'file.ts', 'SURFACE')).toBe('dispatch');
  });

  it('completed at SURFACE allows deepen to DEEP', () => {
    const registry = new InFlightRegistry();
    registry.checkAndRegister('s1', 'file.ts', 'SURFACE');
    registry.complete('s1', 'file.ts', 'SURFACE');
    expect(registry.checkAndRegister('s1', 'file.ts', 'DEEP')).toBe('deepen');
  });

  it('tracks active count', () => {
    const registry = new InFlightRegistry();
    registry.checkAndRegister('s1', 'a.ts', 'SURFACE');
    registry.checkAndRegister('s1', 'b.ts', 'DEEP');
    expect(registry.getActiveCount()).toBe(2);
  });

  it('evicts after TTL', async () => {
    const registry = new InFlightRegistry(50); // 50ms TTL
    registry.checkAndRegister('s1', 'file.ts', 'SURFACE');
    await new Promise(r => setTimeout(r, 60));
    expect(registry.checkAndRegister('s1', 'file.ts', 'SURFACE')).toBe('dispatch');
  });
});
