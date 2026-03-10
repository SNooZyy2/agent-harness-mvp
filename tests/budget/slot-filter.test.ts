import { describe, it, expect } from 'vitest';
import { filterSlotsForAgent, getAgentMaxTokens } from '../../src/budget/slot-filter.js';
import type { BudgetSlot } from '../../src/budget/token-ceiling.js';

describe('SlotFilter — Progressive Disclosure (ADR-005 B4)', () => {
  const allSlots: BudgetSlot[] = [
    { priority: 1, tag: 'ROUTE', content: 'model=sonnet', maxTokens: 100 },
    { priority: 2, tag: 'SYMBOLS', content: 'symbols=auth', maxTokens: 400 },
    { priority: 3, tag: 'SESSION', content: 'id=42', maxTokens: 100 },
    { priority: 4, tag: 'LEARNING', content: 'patterns=5', maxTokens: 100 },
    { priority: 6, tag: 'META', content: 'canary=abc', maxTokens: 50 },
  ];

  it('reader gets symbols + session, NOT routing or learning', () => {
    const filtered = filterSlotsForAgent(allSlots, 'reader');
    const tags = filtered.map(s => s.tag);
    expect(tags).toContain('SYMBOLS');
    expect(tags).toContain('SESSION');
    expect(tags).toContain('META');
    expect(tags).not.toContain('ROUTE');
    expect(tags).not.toContain('LEARNING');
  });

  it('mapper gets symbols + session, NOT routing or learning', () => {
    const filtered = filterSlotsForAgent(allSlots, 'mapper');
    const tags = filtered.map(s => s.tag);
    expect(tags).toContain('SYMBOLS');
    expect(tags).toContain('SESSION');
    expect(tags).not.toContain('ROUTE');
    expect(tags).not.toContain('LEARNING');
  });

  it('synthesizer gets session only', () => {
    const filtered = filterSlotsForAgent(allSlots, 'synthesizer');
    const tags = filtered.map(s => s.tag);
    expect(tags).toContain('SESSION');
    expect(tags).toContain('META');
    expect(tags).not.toContain('ROUTE');
    expect(tags).not.toContain('SYMBOLS');
    expect(tags).not.toContain('LEARNING');
  });

  it('facade-detector gets symbols only', () => {
    const filtered = filterSlotsForAgent(allSlots, 'facade-detector');
    const tags = filtered.map(s => s.tag);
    expect(tags).toContain('SYMBOLS');
    expect(tags).toContain('META');
    expect(tags).not.toContain('ROUTE');
    expect(tags).not.toContain('SESSION');
    expect(tags).not.toContain('LEARNING');
  });

  it('router gets routing + session + learning, NOT symbols', () => {
    const filtered = filterSlotsForAgent(allSlots, 'router');
    const tags = filtered.map(s => s.tag);
    expect(tags).toContain('ROUTE');
    expect(tags).toContain('SESSION');
    expect(tags).toContain('LEARNING');
    expect(tags).toContain('META');
    expect(tags).not.toContain('SYMBOLS');
  });

  it('unknown agent type gets all slots (conservative default)', () => {
    const filtered = filterSlotsForAgent(allSlots, 'unknown-agent');
    expect(filtered).toHaveLength(allSlots.length);
  });

  it('undefined agent type gets all slots', () => {
    const filtered = filterSlotsForAgent(allSlots);
    expect(filtered).toHaveLength(allSlots.length);
  });

  it('max tokens per agent type match ADR-005 table', () => {
    expect(getAgentMaxTokens('reader')).toBe(500);
    expect(getAgentMaxTokens('mapper')).toBe(500);
    expect(getAgentMaxTokens('synthesizer')).toBe(100);
    expect(getAgentMaxTokens('facade-detector')).toBe(400);
    expect(getAgentMaxTokens('router')).toBe(300);
    expect(getAgentMaxTokens('unknown')).toBe(1000);
  });
});
