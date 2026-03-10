/**
 * Per-tier enrichment budgets (ADR-004 D12).
 *
 * Haiku:  500 tokens max enrichment
 * Sonnet: 2,000 tokens max enrichment
 * Opus:   5,000 tokens max enrichment
 *
 * The harness hard ceiling (ADR-005) is 1,000 tokens, so the effective
 * ceiling is min(tier_budget, 1000).
 */

const HARNESS_CEILING = 1000;

const TIER_ENRICHMENT_BUDGETS: Record<string, number> = {
  haiku: 500,
  sonnet: 2000,
  opus: 5000,
};

/** Get the effective enrichment budget for a model tier. */
export function getTierBudget(tier: 'haiku' | 'sonnet' | 'opus' | string): number {
  const tierBudget = TIER_ENRICHMENT_BUDGETS[tier] ?? HARNESS_CEILING;
  return Math.min(tierBudget, HARNESS_CEILING);
}
