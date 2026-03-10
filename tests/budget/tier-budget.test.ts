import { describe, it, expect } from 'vitest';
import { getTierBudget } from '../../src/budget/tier-budget.js';

describe('TierBudget — Per-Tier Enrichment Budgets (ADR-004 D12, B6)', () => {
  it('haiku tier caps enrichment at 500 tokens', () => {
    expect(getTierBudget('haiku')).toBe(500);
  });

  it('sonnet tier caps at 1000 (min of 2K tier budget and 1000 hard ceiling)', () => {
    expect(getTierBudget('sonnet')).toBe(1000);
  });

  it('opus tier caps at 1000 (min of 5K tier budget and 1000 hard ceiling)', () => {
    expect(getTierBudget('opus')).toBe(1000);
  });

  it('unknown tier defaults to 1000 (harness ceiling)', () => {
    expect(getTierBudget('unknown')).toBe(1000);
  });
});
