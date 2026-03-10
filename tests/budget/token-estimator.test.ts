import { describe, it, expect } from 'vitest';
import { estimateTokens } from '../../src/budget/token-estimator.js';

describe('estimateTokens', () => {
  it('estimates ~4 chars per token (ADR-004 §4.4)', () => {
    expect(estimateTokens('a'.repeat(40))).toBe(10);
  });

  it('returns 0 for empty string', () => {
    expect(estimateTokens('')).toBe(0);
  });

  it('rounds up partial tokens', () => {
    expect(estimateTokens('hello')).toBe(2);
  });

  it('handles multi-line text', () => {
    const text = '[ROUTE] model=sonnet confidence=0.92\n[SYMBOLS] auth.ts: 47 exports';
    const tokens = estimateTokens(text);
    expect(tokens).toBe(Math.ceil(text.length / 4));
  });
});
