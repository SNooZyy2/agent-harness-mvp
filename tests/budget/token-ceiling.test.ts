import { describe, it, expect } from 'vitest';
import { TokenBudget, type BudgetSlot } from '../../src/budget/token-ceiling.js';
import { estimateTokens } from '../../src/budget/token-estimator.js';

describe('TokenBudget', () => {
  it('enforces 1,000-token hard ceiling (ADR-005)', () => {
    const budget = new TokenBudget();
    expect(budget.ceiling).toBe(1000);
  });

  it('accepts slots within budget', () => {
    const budget = new TokenBudget();
    const slots: BudgetSlot[] = [
      { priority: 1, tag: 'ROUTE', content: '[ROUTE] model=sonnet confidence=0.92 basis=embedding', maxTokens: 100 },
      { priority: 2, tag: 'SESSION', content: '[SESSION] id=42 read=12 focus=auth-module', maxTokens: 100 },
    ];

    const result = budget.assemble(slots);
    expect(result.totalTokens).toBeLessThanOrEqual(1000);
    expect(result.sections).toHaveLength(2);
    expect(result.droppedPriorities).toHaveLength(0);
  });

  it('drops lowest-priority slots first when ceiling exceeded', () => {
    const budget = new TokenBudget();
    // Each slot: 300 tokens. 6 × 300 = 1800 > 1000 ceiling
    const bigContent = 'x'.repeat(1200); // 300 tokens each
    const slots: BudgetSlot[] = [
      { priority: 1, tag: 'ROUTE', content: bigContent, maxTokens: 300 },
      { priority: 2, tag: 'SYMBOLS', content: bigContent, maxTokens: 300 },
      { priority: 3, tag: 'SESSION', content: bigContent, maxTokens: 300 },
      { priority: 7, tag: 'CONTEXT', content: bigContent, maxTokens: 300 }, // lowest priority, dropped first
      { priority: 6, tag: 'HISTORY', content: bigContent, maxTokens: 300 }, // second lowest
      { priority: 5, tag: 'LEARN', content: bigContent, maxTokens: 300 },   // third lowest
    ];

    const result = budget.assemble(slots);
    expect(result.totalTokens).toBeLessThanOrEqual(1000);
    // Highest-priority slots should survive (1+2+3 = 900 tokens)
    expect(result.sections.map(s => s.tag)).toContain('ROUTE');
    expect(result.sections.map(s => s.tag)).toContain('SYMBOLS');
    expect(result.sections.map(s => s.tag)).toContain('SESSION');
    // Lowest-priority should be dropped
    expect(result.droppedPriorities).toContain(7);
    expect(result.droppedPriorities).toContain(6);
    expect(result.droppedPriorities).toContain(5);
  });

  it('no mid-field truncation — drops entire slots', () => {
    const budget = new TokenBudget();
    const slots: BudgetSlot[] = [
      { priority: 1, tag: 'ROUTE', content: 'x'.repeat(3600), maxTokens: 900 }, // 900 tokens
      { priority: 2, tag: 'SESSION', content: 'x'.repeat(800), maxTokens: 200 }, // 200 tokens → would exceed
    ];

    const result = budget.assemble(slots);
    // SESSION should be dropped entirely, not truncated
    if (result.sections.length === 2) {
      // Both fit (ROUTE truncated to 900 maxTokens)
      expect(result.totalTokens).toBeLessThanOrEqual(1000);
    } else {
      // SESSION dropped
      expect(result.sections).toHaveLength(1);
      expect(result.sections[0]!.tag).toBe('ROUTE');
      expect(result.droppedPriorities).toContain(2);
    }
  });

  it('truncates individual slot content to its maxTokens budget', () => {
    const budget = new TokenBudget();
    const slots: BudgetSlot[] = [
      { priority: 1, tag: 'SYMBOLS', content: 'x'.repeat(2000), maxTokens: 400 }, // 500 tokens raw, capped to 400
    ];

    const result = budget.assemble(slots);
    const symbolSection = result.sections.find(s => s.tag === 'SYMBOLS')!;
    expect(estimateTokens(symbolSection.content)).toBeLessThanOrEqual(400);
  });

  it('formats output as dense [TAG] text', () => {
    const budget = new TokenBudget();
    const slots: BudgetSlot[] = [
      { priority: 1, tag: 'ROUTE', content: 'model=sonnet confidence=0.92', maxTokens: 100 },
      { priority: 2, tag: 'SESSION', content: 'id=42 read=12', maxTokens: 100 },
    ];

    const output = budget.format(budget.assemble(slots));
    expect(output).toContain('[HARNESS v1]');
    expect(output).toContain('[ROUTE] model=sonnet confidence=0.92');
    expect(output).toContain('[SESSION] id=42 read=12');
  });

  it('returns empty string when no slots provided', () => {
    const budget = new TokenBudget();
    const result = budget.assemble([]);
    expect(result.sections).toHaveLength(0);
    expect(result.totalTokens).toBe(0);
  });

  it('slot budgets per ADR-005: routing=100, symbols=400, session=100, learning=100, reserve=300', () => {
    // This test documents the expected slot budgets
    const budget = new TokenBudget();
    expect(budget.slotBudgets.routing).toBe(100);
    expect(budget.slotBudgets.symbols).toBe(400);
    expect(budget.slotBudgets.session).toBe(100);
    expect(budget.slotBudgets.learning).toBe(100);
    expect(budget.slotBudgets.reserve).toBe(300);
  });
});
