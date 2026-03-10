const CHARS_PER_TOKEN = 4;

/**
 * Estimate token count using 4-chars-per-token approximation (ADR-004 §4.4).
 * ~10% error is acceptable for budget enforcement.
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
