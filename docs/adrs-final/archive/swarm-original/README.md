# Original ADRs (Pre-Pivot Baseline)

Saved from commit `db84e26` (master) before the single-agent-first pivot (ADR-010).

These files contain the **unmodified** versions of every ADR that was modified by the pivot.
When Phase 3 exit criteria are met and swarm work begins (Phase 4), use these as the
reference designs — they are more complete than the deferred versions in `adrs-final/`.

## Files

| File | What it preserves |
|------|-------------------|
| `ADR-001-sidecar-process-architecture.md` | Original endpoint surface with swarm endpoints in Phase 2 (not Phase 3+) |
| `ADR-005-token-budget-and-observability.md` | Original CLAUDE.md pruning plan with swarm sections in Phase 2-3 |
| `ADR-008-phasing-migration-convergence.md` | Original 4-phase plan with swarm in Phase 2, V3 convergence map |
| `ADR-009-swarm-coordination-and-agent-registry.md` | Full swarm design: 7 Parts, agent type specs, token budgets, auto-synthesis, meta-strategy learning, harness integration, model escalation |
| `DDD-bounded-context-map.md` | Swarm Context as active Phase 2 bounded context with full aggregate definitions |
