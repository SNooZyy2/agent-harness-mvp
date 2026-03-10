import { describe, it, expect } from 'vitest';
import { EventDedup } from '../../src/routing/event-dedup.js';

describe('EventDedup — D13 Layer 2 (ADR-004 Part 7)', () => {
  it('first event is always new', () => {
    const dedup = new EventDedup();
    expect(dedup.isNew('event-1')).toBe(true);
  });

  it('duplicate event returns false', () => {
    const dedup = new EventDedup();
    dedup.isNew('event-1');
    expect(dedup.isNew('event-1')).toBe(false);
  });

  it('different events are both new', () => {
    const dedup = new EventDedup();
    expect(dedup.isNew('event-1')).toBe(true);
    expect(dedup.isNew('event-2')).toBe(true);
  });

  it('throws on empty eventId', () => {
    const dedup = new EventDedup();
    expect(() => dedup.isNew('')).toThrow('eventId must not be empty');
  });

  it('tracks duplicate count', () => {
    const dedup = new EventDedup();
    dedup.isNew('event-1');
    dedup.isNew('event-1');
    dedup.isNew('event-1');
    const stats = dedup.getStats();
    expect(stats.duplicates).toBe(2);
    expect(stats.total).toBe(3);
  });

  it('evicts entries after TTL', async () => {
    const dedup = new EventDedup(50); // 50ms TTL
    dedup.isNew('event-1');
    await new Promise(r => setTimeout(r, 60));
    expect(dedup.isNew('event-1')).toBe(true); // Should be new again
  });

  it('uses 60-second default TTL', () => {
    const dedup = new EventDedup();
    dedup.isNew('event-1');
    // Within TTL, should still be duplicate
    expect(dedup.isNew('event-1')).toBe(false);
  });
});
