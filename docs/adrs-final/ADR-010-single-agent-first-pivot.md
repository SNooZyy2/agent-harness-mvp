# ADR-010: Single-Agent-First Pivot

**Status:** Accepted
**Date:** 2026-03-09
**Deciders:** Engineering
**Related:** ADR-001–ADR-009, ADR-008 (Phasing — revised by this ADR), ADR-009 (Swarm — deferred by this ADR)

---

## Context

ADRs 001–009 were designed as a complete system spanning single-agent foundations (ADR-001 through ADR-008) and multi-agent swarm coordination (ADR-009). The original ADR-008 phasing placed swarm work in Phase 2, running immediately after the minimum viable single-agent harness.

Three signals triggered a reassessment:

### 1. Research Coverage Data

The ruvnet-research audit analyzed 18,400+ files across the ecosystem. The domains most relevant to the harness show a clear split:

| Domain | Genuine Coverage | Implication |
|--------|-----------------|-------------|
| memory-and-learning | 73% | Strong foundation — single-agent core |
| model-routing | 100% | Fully understood — single-agent |
| hook-pipeline | 100% | Fully understood — single-agent |
| process-spawning | 100% | Fully understood — single-agent |
| **swarm-coordination** | **47%** | **Over half is facades — highest risk** |
| agent-lifecycle | 44% | Also risky |

The four strongest domains (73–100% genuine) are all **single-agent primitives**. Swarm coordination is the second-weakest domain at 47% — meaning over half the reference code is facades that would need to be rebuilt from scratch.

### 2. The ruvnet Ecosystem's #1 Failure

The project CLAUDE.md states: *"The ruvnet ecosystem's #1 failure was isolated packages with no real cross-package wiring."* Swarm is the ultimate cross-package wiring problem. If core modules (embeddings, attention, memory, vector-ops) don't work reliably as single-agent components first, swarm coordination amplifies broken foundations.

### 3. The Phase 1 Exit Criteria Haven't Been Met

Phase 1 (minimum viable harness) is still in planning. No sidecar exists. No SONA trajectory has been recorded. Adding swarm coordination scope before the learning loop is proven end-to-end repeats the pattern that produced the 33K-line facade codebase.

---

## Decision

**Defer all swarm coordination work (ADR-009) to Phase 4. Harden the single-agent harness through Phases 1–3 before attempting multi-agent coordination.**

### What Changed

| ADR | Change | Rationale |
|-----|--------|-----------|
| **ADR-001** | Swarm endpoints moved from Phase 2 to Phase 3+ | Swarm endpoints depend on proven single-agent routing |
| **ADR-005** | CLAUDE.md swarm section pruning deferred to Phase 3+ | Swarm sections still needed as reference until harness replaces them |
| **ADR-008** | Phase 3 becomes "Hardening & Optimization"; Phase 4 becomes "Swarm Coordination (Deferred)" | Single-agent must be production-stable before swarm begins |
| **ADR-009** | Status changed to "Deferred" | All swarm work blocked until Phase 3 exit criteria met |
| **DDD Map** | Swarm Context marked as deferred (Phase 4) | Architectural boundary preserved but not active |

### What Didn't Change

| ADR | Unchanged | Why |
|-----|-----------|-----|
| **ADR-001** | Sidecar architecture, process model, state ownership | Already single-agent focused |
| **ADR-002** | Hook bridge design, 8-hook surface | Already single-agent focused |
| **ADR-003** | Learning loop, SONA integration, concurrency model | Already single-agent focused (concurrency is about parallel Task tool completions, not swarm) |
| **ADR-004** | Routing, determinism, idempotency | Already single-agent focused |
| **ADR-006** | Symbol index, code intelligence | Already single-agent focused |
| **ADR-007** | Resilience, degradation hierarchy, session isolation | Already single-agent focused (multi-tenancy is about multiple terminals, not swarm) |

### The New Phase Structure

```
Phase 1: Minimum Viable Harness (~600 LOC)
  └─ Proves: learning loop works end-to-end
  └─ Exit: ≥60% routing accuracy on 148-session replay

Phase 2: Code-Aware Routing (~300 LOC)
  └─ Proves: code context improves routing
  └─ Exit: ≥70% accuracy, 20+ stable sessions

Phase 3: Hardening & Optimization (~400 LOC)
  └─ Proves: single-agent harness is production-grade
  └─ Exit: 50+ sessions, A/B shows ≥10pp improvement over baseline

Phase 4: Swarm Coordination (~340+ LOC) — DEFERRED
  └─ Blocked until Phase 3 exit criteria met
  └─ Scope: ADR-009 Parts 1–7
  └─ Proves: multi-agent coordination benefits from harness awareness
```

### Swarm Interfaces Designed Now, Built Later

The pivot is **architecture-aware, not architecture-ignorant**. Key swarm-enabling patterns are preserved in the Phase 1–3 design:

- **Dependency injection** in ADR-001: `AgentExecutor` interface allows swapping Task tool for swarm-aware execution later
- **Session isolation** in ADR-007: per-session trajectory buffers support both single-agent and multi-agent models
- **Namespace separation** in ADR-007: workflow embedding prefix works for both single-agent workflows and swarm contexts
- **Token budget architecture** in ADR-005: per-hook ceiling extends naturally to per-swarm ceiling

These interfaces cost nothing to maintain and prevent a "breaking rewrite" when swarm work begins.

---

## Consequences

### Positive

- **Reduced risk.** The highest-risk domain (47% genuine coverage) is deferred until the foundation is proven.
- **Faster time to value.** Phase 1 delivers a working learning loop without waiting for swarm infrastructure.
- **Clearer exit criteria.** Each phase proves one hypothesis before the next begins. No "build everything, test later."
- **ADR-009 preserved.** The swarm design is deferred, not deleted. When Phase 3 is stable, ADR-009 provides a ready-made plan.

### Negative

- **No multi-agent optimization in Phases 1–3.** Users running swarm workflows get per-agent routing improvements but no swarm-level learning or token budgets until Phase 4.
- **Dual-authority period extended.** CLAUDE.md swarm sections remain active longer (until Phase 4), creating a longer period where manual swarm rules and harness routing coexist.

### Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| Phase 4 never happens (swarm perpetually deferred) | Medium | Phase 3 exit criteria are explicit and measurable. If met, Phase 4 has a clear starting point in ADR-009. |
| Single-agent harness design makes swarm integration harder later | Low | Swarm interfaces are designed now (DI, session isolation, namespace separation). The integration points exist even though the implementation is deferred. |
| Users expect swarm features sooner | Low | The existing CLAUDE.md swarm rules continue to function. Users lose nothing — they gain single-agent improvements. |

---

## References

- Research coverage data: `/home/snoozyy/agent-harness-mvp/CLAUDE.md` (Ground Truth tables)
- ADR-008 (revised): Phase structure updated per this decision
- ADR-009 (deferred): Swarm coordination design preserved for Phase 4
- DDD Bounded Context Map (revised): Swarm Context marked as Phase 4
