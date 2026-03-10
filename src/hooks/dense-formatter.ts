import type { RouteResponse, LearnResponse } from '../shared/types.js';
import { estimateTokens } from '../budget/token-estimator.js';

const HEADER = '[HARNESS v1]';
const MAX_ROUTE_TOKENS = 200;

/**
 * Format a RouteResponse as dense [TAG] key=value text for hook stdout (ADR-002).
 * Enrichment sections are already structured with priority/tag/content (ADR-004 D12).
 * Enforces ≤200 token ceiling by dropping lowest-priority lines from the end.
 */
export function formatRouteResponse(response: RouteResponse): string {
  const lines: string[] = [HEADER];

  lines.push(`[ROUTING] model=${response.tier} confidence=${response.confidence.toFixed(2)} basis=${response.reason}`);

  if (response.enrichment) {
    // Sections are already priority-ordered from the budget assembler
    for (const section of response.enrichment) {
      lines.push(`[${section.tag}] ${section.content}`);
    }
  }

  // Enforce 200-token ceiling by dropping lines from the end (lowest priority last)
  let output = lines.join('\n');
  while (estimateTokens(output) > MAX_ROUTE_TOKENS && lines.length > 2) {
    lines.pop();
    output = lines.join('\n');
  }

  return output;
}

/**
 * Format a LearnResponse as dense [TAG] text for post-task hook stdout (ADR-002).
 * Includes patterns= and buffer= fields per ADR-003 pseudocode.
 */
export function formatLearnResponse(
  response: LearnResponse,
  extra?: { patternCount?: number; bufferSize?: number },
): string {
  const lines: string[] = [HEADER];

  let learnLine = `[LEARN] trajectory=${response.trajectoryId} quality=${response.quality.toFixed(2)}`;
  learnLine += ` patterns=${extra?.patternCount ?? 0}`;
  learnLine += ` buffer=${extra?.bufferSize ?? 0}`;
  if (response.divergence) {
    learnLine += ' diverged=true';
  }
  lines.push(learnLine);

  return lines.join('\n');
}
