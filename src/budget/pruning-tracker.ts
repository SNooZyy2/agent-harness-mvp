export interface PrunableSection {
  readonly name: string;
  readonly estimatedTokens: number;
  readonly phase: number;
  readonly reason: string;
}

/**
 * Sections that can be pruned from CLAUDE.md when the harness replaces their function.
 * From ADR-005 §CLAUDE.md Pruning: phase-gated removal tied to metrics.
 */
const PRUNABLE_SECTIONS: readonly PrunableSection[] = [
  // Phase 1: sidecar running, routing active
  { name: '3-Tier Model Routing', estimatedTokens: 300, phase: 1, reason: 'Harness selects models' },
  // Phase 2: routing accuracy >0.5 for 20+ dispatches
  { name: 'Model Routing Authority', estimatedTokens: 200, phase: 2, reason: 'Harness enforces this' },
  { name: 'Redundant routing directives', estimatedTokens: 300, phase: 2, reason: 'Harness replaces manual routing' },
  // Phase 3+: swarm coordination active
  { name: 'Swarm Activation Rules', estimatedTokens: 500, phase: 3, reason: 'Deferred until harness handles swarm' },
  { name: 'Trigger Phrases', estimatedTokens: 400, phase: 3, reason: 'Swarm-related, revisit Phase 3+' },
  { name: 'Research Swarm Compositions', estimatedTokens: 600, phase: 3, reason: 'Swarm-related, revisit Phase 3+' },
];

/**
 * PruningTracker — identifies CLAUDE.md sections the harness can replace (ADR-005 Part 3).
 * Each phase gate adds more prunable sections as the harness proves competence.
 */
export class PruningTracker {
  getPrunableSections(phase: number): readonly PrunableSection[] {
    return PRUNABLE_SECTIONS.filter(s => s.phase <= phase);
  }

  estimateSavings(phase: number): number {
    return this.getPrunableSections(phase)
      .reduce((sum, s) => sum + s.estimatedTokens, 0);
  }
}
