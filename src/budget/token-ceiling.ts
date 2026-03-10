import { estimateTokens } from './token-estimator.js';

const CEILING = 1000;
const HEADER = '[HARNESS v1]';

export interface BudgetSlot {
  readonly priority: number;  // lower = higher priority (1 = never drop)
  readonly tag: string;
  readonly content: string;
  readonly maxTokens: number;
}

interface AssembledSection {
  readonly tag: string;
  readonly content: string;
  readonly tokens: number;
  readonly priority: number;
}

export interface AssemblyResult {
  readonly sections: readonly AssembledSection[];
  readonly totalTokens: number;
  readonly droppedPriorities: readonly number[];
}

interface SlotBudgets {
  readonly routing: number;
  readonly symbols: number;
  readonly session: number;
  readonly learning: number;
  readonly reserve: number;
}

/**
 * TokenBudget — enforces 1,000-token hard ceiling on all harness-injected context (ADR-005).
 * Drops lowest-priority slots first. No mid-field truncation — entire slots are dropped.
 * Individual slot content is truncated to its maxTokens budget.
 */
export class TokenBudget {
  readonly ceiling = CEILING;

  readonly slotBudgets: SlotBudgets = {
    routing: 100,
    symbols: 400,
    session: 100,
    learning: 100,
    reserve: 300,
  };

  /**
   * Assemble slots into sections that fit within the token ceiling.
   * Slots are sorted by priority (ascending = highest priority first).
   * Lowest-priority slots are dropped when ceiling is exceeded.
   *
   * @param slots - Budget slots to assemble
   * @param ceilingOverride - Optional ceiling override (e.g., per-tier budget from ADR-004).
   *   Effective ceiling is min(ceilingOverride, CEILING) to enforce the hard 1000-token cap.
   */
  assemble(slots: readonly BudgetSlot[], ceilingOverride?: number): AssemblyResult {
    if (slots.length === 0) {
      return { sections: [], totalTokens: 0, droppedPriorities: [] };
    }

    const effectiveCeiling = ceilingOverride !== undefined
      ? Math.min(ceilingOverride, this.ceiling)
      : this.ceiling;

    // Sort by priority ascending (1 = highest priority, added first)
    const sorted = [...slots].sort((a, b) => a.priority - b.priority);

    const sections: AssembledSection[] = [];
    let totalTokens = 0;
    const droppedPriorities: number[] = [];

    for (const slot of sorted) {
      // Truncate content to slot's maxTokens budget
      const truncated = truncateToTokens(slot.content, slot.maxTokens);
      const tokens = estimateTokens(truncated);

      if (totalTokens + tokens <= effectiveCeiling) {
        sections.push({
          tag: slot.tag,
          content: truncated,
          tokens,
          priority: slot.priority,
        });
        totalTokens += tokens;
      } else {
        droppedPriorities.push(slot.priority);
      }
    }

    return { sections, totalTokens, droppedPriorities };
  }

  /**
   * Format assembled sections as dense [TAG] text output.
   */
  format(result: AssemblyResult): string {
    if (result.sections.length === 0) return '';

    const lines = [HEADER];
    for (const section of result.sections) {
      lines.push(`[${section.tag}] ${section.content}`);
    }
    return lines.join('\n');
  }
}

/**
 * Truncate text to fit within a token budget.
 * Cuts at character boundary (4 chars/token).
 */
function truncateToTokens(text: string, maxTokens: number): string {
  const maxChars = maxTokens * 4;
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars);
}
