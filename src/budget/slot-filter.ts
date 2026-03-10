import type { BudgetSlot } from './token-ceiling.js';

/**
 * Progressive disclosure by agent type (ADR-005).
 *
 * Different agent types receive different context slots:
 *   reader:          symbols + session (~500 tokens)
 *   mapper:          symbols + session (~500 tokens)
 *   synthesizer:     session only (~100 tokens)
 *   facade-detector: symbols only (~400 tokens)
 *   router:          routing + session + learning (~300 tokens)
 */

interface SlotVisibility {
  readonly routing: boolean;
  readonly symbols: boolean;
  readonly session: boolean;
  readonly learning: boolean;
  readonly meta: boolean;
}

const AGENT_SLOT_MAP: Record<string, SlotVisibility> = {
  reader:            { routing: false, symbols: true,  session: true,  learning: false, meta: true },
  mapper:            { routing: false, symbols: true,  session: true,  learning: false, meta: true },
  synthesizer:       { routing: false, symbols: false, session: true,  learning: false, meta: true },
  'facade-detector': { routing: false, symbols: true,  session: false, learning: false, meta: true },
  router:            { routing: true,  symbols: false, session: true,  learning: true,  meta: true },
};

// Tag-to-slot-type mapping
const TAG_TO_SLOT: Record<string, keyof SlotVisibility> = {
  ROUTE: 'routing',
  SYMBOLS: 'symbols',
  DEPS: 'symbols',
  SESSION: 'session',
  HISTORY: 'session',
  LEARNING: 'learning',
  LEARN: 'learning',
  META: 'meta',
};

/**
 * Filter budget slots based on agent type.
 * Unknown agent types receive all slots (conservative default).
 */
export function filterSlotsForAgent(slots: readonly BudgetSlot[], agentType?: string): BudgetSlot[] {
  if (!agentType) return [...slots];

  const visibility = AGENT_SLOT_MAP[agentType];
  if (!visibility) return [...slots]; // Unknown agent type: all slots

  return slots.filter(slot => {
    const slotType = TAG_TO_SLOT[slot.tag.toUpperCase()];
    if (!slotType) return true; // Unknown tag: include by default
    return visibility[slotType];
  });
}

/** Get expected max token budget for an agent type. */
export function getAgentMaxTokens(agentType: string): number {
  switch (agentType) {
    case 'reader':
    case 'mapper':
      return 500;
    case 'synthesizer':
      return 100;
    case 'facade-detector':
      return 400;
    case 'router':
      return 300;
    default:
      return 1000;
  }
}
