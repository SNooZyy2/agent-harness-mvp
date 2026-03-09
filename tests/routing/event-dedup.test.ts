import { describe, it, expect } from 'vitest';
import { EventDedup } from '../../src/routing/event-dedup.js';

describe('EventDedup', () => {
  it('allows first occurrence of an event', () => {
    const dedup = new EventDedup();
    expect(dedup.isDuplicate('evt-1')).toBe(false);
  });

  it('rejects second occurrence of the same event', () => {
    const dedup = new EventDedup();
    dedup.isDuplicate('evt-1');
    expect(dedup.isDuplicate('evt-1')).toBe(true);
  });

  it('allows different event IDs', () => {
    const dedup = new EventDedup();
    expect(dedup.isDuplicate('evt-1')).toBe(false);
    expect(dedup.isDuplicate('evt-2')).toBe(false);
  });

  it('allows event after TTL expires', async () => {
    const dedup = new EventDedup(50); // 50ms TTL
    dedup.isDuplicate('evt-1');

    await new Promise((r) => setTimeout(r, 60));
    dedup.evictExpired();

    expect(dedup.isDuplicate('evt-1')).toBe(false);
  });

  it('tracks size correctly', () => {
    const dedup = new EventDedup();
    dedup.isDuplicate('evt-1');
    dedup.isDuplicate('evt-2');
    dedup.isDuplicate('evt-1'); // duplicate, should not increase size
    expect(dedup.size()).toBe(2);
  });

  it('reports duplicate count', () => {
    const dedup = new EventDedup();
    dedup.isDuplicate('evt-1');
    dedup.isDuplicate('evt-1');
    dedup.isDuplicate('evt-1');
    expect(dedup.getDuplicateCount()).toBe(2);
  });
});
