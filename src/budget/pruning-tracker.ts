export interface PrunableSection {
  readonly name: string;
  readonly estimatedTokens: number;
  readonly phase: number;
  readonly reason: string;
}

/**
 * Metric gates per ADR-005 §CLAUDE.md Pruning.
 * Each phase has a metric condition that must be satisfied before its sections are prunable.
 * "If routing accuracy drops below threshold, pruned sections are restored."
 */
export interface MetricGate {
  /** Minimum routing accuracy required (null = no accuracy gate). */
  readonly minAccuracy: number | null;
  /** Minimum number of dispatches before the gate can be evaluated. */
  readonly minDispatches: number;
  /** Whether the sidecar must be actively running. */
  readonly sidecarActive: boolean;
}

/** Metrics snapshot passed to the pruning tracker for gate evaluation. */
export interface PruningMetrics {
  readonly routingAccuracy: number | null;
  readonly totalDispatches: number;
  readonly sidecarRunning: boolean;
}

/**
 * Per-phase metric gates from ADR-005:
 * - Phase 1: sidecar running, routing active
 * - Phase 2: routing accuracy >0.5 for 20+ dispatches
 * - Phase 3+: swarm coordination active (deferred, requires all Phase 2 gates + more)
 */
const PHASE_GATES: Readonly<Record<number, MetricGate>> = {
  1: { minAccuracy: null, minDispatches: 0, sidecarActive: true },
  2: { minAccuracy: 0.5, minDispatches: 20, sidecarActive: true },
  3: { minAccuracy: 0.5, minDispatches: 20, sidecarActive: true },
};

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
 *
 * Metric-gating: sections are only prunable when their phase's metric gate is satisfied.
 * Per ADR-005: "Each phase is gated on metrics — pruning doesn't happen until the harness
 * proves it can replace the manual rules. If routing accuracy drops below threshold,
 * pruned sections are restored."
 */
export class PruningTracker {
  /**
   * Get sections prunable at the given phase, without metric gating.
   * Use getMetricGatedSections() for production use that respects ADR-005 gates.
   */
  getPrunableSections(phase: number): readonly PrunableSection[] {
    return PRUNABLE_SECTIONS.filter(s => s.phase <= phase);
  }

  /**
   * Get sections that are actually prunable given current metrics.
   * A section is only prunable if both:
   * 1. Its phase <= the current phase
   * 2. Its phase's metric gate is satisfied by the current metrics
   *
   * This implements the ADR-005 requirement that pruning is gated on metrics
   * and sections are restored if accuracy drops below threshold.
   */
  getMetricGatedSections(phase: number, metrics: PruningMetrics): readonly PrunableSection[] {
    return PRUNABLE_SECTIONS.filter(s => {
      if (s.phase > phase) return false;
      return this.isGateSatisfied(s.phase, metrics);
    });
  }

  /**
   * Check whether a specific phase's metric gate is satisfied.
   */
  isGateSatisfied(phase: number, metrics: PruningMetrics): boolean {
    const gate = PHASE_GATES[phase];
    if (!gate) return false;

    if (gate.sidecarActive && !metrics.sidecarRunning) return false;
    if (gate.minDispatches > 0 && metrics.totalDispatches < gate.minDispatches) return false;
    if (gate.minAccuracy !== null) {
      if (metrics.routingAccuracy === null) return false;
      if (metrics.routingAccuracy < gate.minAccuracy) return false;
    }

    return true;
  }

  estimateSavings(phase: number): number {
    return this.getPrunableSections(phase)
      .reduce((sum, s) => sum + s.estimatedTokens, 0);
  }

  /**
   * Estimate savings considering metric gates — only counts sections
   * whose metric gates are currently satisfied.
   */
  estimateGatedSavings(phase: number, metrics: PruningMetrics): number {
    return this.getMetricGatedSections(phase, metrics)
      .reduce((sum, s) => sum + s.estimatedTokens, 0);
  }
}
