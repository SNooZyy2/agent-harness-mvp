import type { RouteResponse, LearnResponse } from '../shared/types.js';
import { estimateTokens } from '../budget/token-estimator.js';

export { estimateTokens } from '../budget/token-estimator.js';

const HEADER = '[HARNESS v1]';
const MAX_ROUTE_TOKENS = 200;

/**
 * Format a RouteResponse as dense [TAG] key=value text for hook stdout (ADR-002).
 * Enforces ≤200 token ceiling by truncating enrichment lines.
 */
export function formatRouteResponse(response: RouteResponse): string {
  const lines: string[] = [HEADER];

  lines.push(`[ROUTE] model=${response.tier} confidence=${response.confidence} basis=${response.reason}`);

  if (response.enrichment) {
    const enrichment = response.enrichment;

    // Group enrichment keys into tagged lines
    const symbolKeys = ['symbols'];
    const depKeys = ['deps'];
    const historyKeys = ['similar', 'succeeded', 'avg_time', 'last_failure'];

    const symbolParts = collectParts(enrichment, symbolKeys);
    if (symbolParts) lines.push(`[SYMBOLS] ${symbolParts}`);

    const depParts = collectParts(enrichment, depKeys);
    if (depParts) lines.push(`[DEPS] ${depParts}`);

    const historyParts = collectParts(enrichment, historyKeys);
    if (historyParts) lines.push(`[HISTORY] ${historyParts}`);

    // Any remaining keys go into [META]
    const used = new Set([...symbolKeys, ...depKeys, ...historyKeys]);
    const remaining = Object.entries(enrichment)
      .filter(([k]) => !used.has(k))
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    if (remaining) lines.push(`[META] ${remaining}`);
  }

  // Enforce 200-token ceiling by dropping lines from the end
  let output = lines.join('\n');
  while (estimateTokens(output) > MAX_ROUTE_TOKENS && lines.length > 2) {
    lines.pop();
    output = lines.join('\n');
  }

  return output;
}

/**
 * Format a LearnResponse as dense [TAG] text for post-task hook stdout (ADR-002).
 */
export function formatLearnResponse(response: LearnResponse): string {
  const lines: string[] = [HEADER];

  let learnLine = `[LEARN] trajectory=${response.trajectoryId} quality=${response.quality}`;
  if (response.divergence) {
    learnLine += ' diverged=true';
  }
  lines.push(learnLine);

  return lines.join('\n');
}

function collectParts(enrichment: Record<string, string>, keys: string[]): string | null {
  const parts = keys
    .filter(k => k in enrichment)
    .map(k => `${k}=${enrichment[k]}`);
  return parts.length > 0 ? parts.join(' ') : null;
}
