# Cross-ADR Consistency Check

**Date:** 2026-03-09
**Purpose:** Verify that the 9 ADRs + DDD map form a consistent, non-contradictory specification

---

## Schema Conflicts

### harness.db Table Count

| ADR | Tables Defined | Tables |
|-----|---------------|--------|
| ADR-001 | 7 | routing_decisions, sona_trajectories, ewc_state, hnsw_snapshot, harness_metrics, symbol_index, symbol_embeddings |
| ADR-003 | 4 | sona_trajectories (redefined), sona_patterns (new), ewc_state (redefined), routing_decisions (redefined) |
| ADR-004 | 1 | routing_divergences (new) |
| ADR-006 | 1 | metadata (new), symbol_embeddings (moved from ADR-001) |
| ADR-009 | 4 | agent_type_specs, swarm_budgets, swarm_trajectories, swarm_partial_results |

**Issue:** ADR-001 and ADR-003 define overlapping tables with slightly different schemas.

| Table | ADR-001 Schema | ADR-003 Schema | Conflict? |
|-------|---------------|----------------|-----------|
| `sona_trajectories` | `trajectory_id TEXT UNIQUE`, `steps TEXT`, `outcome TEXT`, `reward REAL`, `session_context TEXT` | `trajectory_id INTEGER`, `quality REAL`, `model TEXT`, `task_description TEXT` | **YES** — different column sets, different trajectory_id types |
| `ewc_state` | Multi-row (per task_id), `penalty_strength REAL` | Single-row (`CHECK id = 1`), no penalty_strength | **YES** — fundamental design difference |
| `routing_decisions` | `confidence REAL`, `source TEXT`, `outcome TEXT` | `trajectory_id INTEGER`, `recommended_model TEXT`, `actual_model TEXT`, `basis TEXT` | **YES** — different columns |

**Resolution needed:** ADR-003 should be the authoritative schema for learning-related tables (it was written with deeper understanding of the SONA API). ADR-001's schema should be treated as a draft that ADR-003 supersedes.

### symbol_index Placement

| ADR | Says |
|-----|------|
| ADR-001 | `symbol_index` and `symbol_embeddings` tables in harness.db |
| ADR-006 | Explicitly revises ADR-001: symbols stay in research.db, only embeddings in harness.db |

**Resolution:** ADR-006 wins. This is explicitly documented as "Revises: E16." ADR-001's `symbol_index` table definition should be removed from harness.db and exists in research.db instead.

---

## Endpoint Conflicts

### Sidecar HTTP Endpoints

| ADR | Endpoints Defined |
|-----|-------------------|
| ADR-001 | `/route`, `/learn`, `/query`, `/consolidate`, `/stats`, `/health` (6 total) |
| ADR-002 | `/route`, `/learn`, `/guard`, `/record`, `/init`, `/shutdown` (6 total — different set!) |
| ADR-004 | `/route`, `/route-outcome`, `/enrich` (3 total — new ones) |
| ADR-009 | `/swarm/init`, `/swarm/route`, `/swarm/complete`, `/swarm/status` (4 total) |

**Issue:** ADR-001 and ADR-002 define different endpoint sets.

| ADR-001 | ADR-002 | Match? |
|---------|---------|--------|
| `/route` | `/route` | Yes |
| `/learn` | `/learn` (via post-task.sh) | Yes |
| `/query` | — | ADR-001 only |
| `/consolidate` | — | ADR-001 only |
| `/stats` | — | ADR-001 only |
| `/health` | — | ADR-001 only |
| — | `/guard` | ADR-002 only (Phase 2) |
| — | `/record` | ADR-002 only (Phase 2) |
| — | `/init` | ADR-002 only |
| — | `/shutdown` | ADR-002 only |

**Resolution:** The combined endpoint surface is: `/route`, `/learn`, `/guard` (Phase 2), `/record` (Phase 2), `/init`, `/shutdown`, `/query`, `/consolidate`, `/stats`, `/health`, plus 4 swarm endpoints from ADR-009. Total: 14 endpoints (10 core + 4 swarm). Phase 1 scope: `/route`, `/learn`, `/health`, `/stats` (4 endpoints).

### ADR-004 Endpoint `/route-outcome`

ADR-004 defines `POST /route-outcome` for recording recommended vs actual model divergence. This overlaps with `POST /learn` (ADR-001/002/003) which also records routing outcomes.

**Resolution:** `/route-outcome` should be merged into `/learn`. The post-task hook already sends outcome data to `/learn`; divergence tracking is a computation within that handler, not a separate endpoint.

### ADR-004 Endpoint `/enrich`

ADR-004 defines `POST /enrich` for prompt assembly. This is called by the pre-task hook *after* `/route`.

**Resolution:** Merge into `/route`. The `/route` response already includes enrichment data (symbols, session state, learning hints per ADR-002's output format). A separate enrichment endpoint adds an extra HTTP round-trip per hook call.

---

## Latency Budget Conflicts

| ADR | Component | Target |
|-----|-----------|--------|
| ADR-001 | Per-request latency | <50ms, ceiling 200ms |
| ADR-001 | Startup time | <2s, ceiling 5s |
| ADR-002 | pre-task.sh response | <50ms when sidecar running |
| ADR-002 | Hook timeout | 2000ms |
| ADR-005 | CPU per MCP call | <100ms, ceiling 200ms |
| ADR-005 | Startup (cold) | 0.5-1.6s, ceiling 2s |
| ADR-005 | Wake from sleep | 0.2-0.7s, ceiling 1s |

**Issue:** ADR-001 says startup ceiling is 5s; ADR-005 says 2s. ADR-008 says cold-start with seeded data must be < 5s.

**Resolution:** ADR-005's targets are more specific (component-level profiling). Use ADR-005's targets for individual components, ADR-001's ceiling for end-to-end startup (which includes seeding from trajectories.json).

---

## Token Budget Consistency

All ADRs agree on the 1,000-token ceiling (H24). Verified cross-references:

- ADR-002: 370-510 tokens per agent lifecycle (within ceiling)
- ADR-004: Priority-ordered enrichment drops at ceiling
- ADR-005: 1,000-token ceiling with 300-token reserve
- ADR-006: Symbol manifest budgeted at ~400 tokens (Priority 5 in drop order)
- ADR-009: Swarm overhead = 1,000 × agent_count

**Consistent.** No conflicts.

---

## Degradation Level Consistency

ADR-007 defines the 5-level hierarchy. Cross-checking against other ADRs:

| Level | ADR-007 Definition | ADR-001 Reference | ADR-002 Reference | Consistent? |
|-------|-------------------|-------------------|-------------------|-------------|
| 4 (Full) | SONA + Router + Index + Sidecar | — | — | Yes |
| 3 (Learning) | Router + Index (SONA down) | — | — | Yes |
| 2 (Static) | Defaults + Index (Router down) | — | — | Yes |
| 1 (Minimal) | Defaults + paths (Index down) | — | `intelligence.cjs` as Level 1 fallback | Yes |
| 0 (Bypass) | Raw Claude Code (Sidecar dead) | "fail-open" | "K33 Level 0" | Yes |

**Consistent.** All ADRs reference the same hierarchy.

---

## Phase Assignment Consistency

Cross-checking ADR-008's phase assignments against feature mentions in other ADRs:

| Feature | ADR-008 Phase | Other ADR | Consistent? |
|---------|--------------|-----------|-------------|
| Sidecar shell | Phase 1 | ADR-001 | Yes |
| 2 hook scripts | Phase 1 | ADR-002 | Yes |
| SONA integration | Phase 1 | ADR-003 | Yes |
| Router integration | Phase 1 | ADR-004 | Yes |
| Metrics store | Phase 1 | ADR-005 | Yes |
| Health endpoint | Phase 1 | ADR-007 | Yes |
| Symbol index | Phase 2 | ADR-006 "Phase 1 of ADR-006" | **Minor conflict** — ADR-006 calls its incremental rebuild "Phase 1" but ADR-008 places it in harness Phase 2 |
| EWC memory | Phase 2 | ADR-003 | Yes |
| CLAUDE.md pruning | Phase 2 | ADR-005 | Yes |
| Agent Booster WASM | Phase 3 | ADR-008 | Yes |
| MoE attention | Phase 3 | ADR-008 | Yes |
| Graph-node deps | Phase 3 | ADR-008 | Yes |
| GNN compression | Phase 4 | ADR-008 | Yes |
| Swarm coordination | Phase 2 | ADR-009 | Yes |

**One minor conflict:** ADR-006 uses "Phase 1/2/3/4" internally for its own incremental delivery, while ADR-008 uses "Phase 1/2/3/4" for the harness-wide rollout. ADR-006's "Phase 1" (incremental rebuild) lands in harness Phase 2. This is confusing but not contradictory — just different scoping of "phase."

---

## Dependency Chain Validation

```
ADR-001 (Sidecar)
  ├── ADR-002 (Hook Bridge) — depends on sidecar endpoints
  ├── ADR-003 (Learning) — depends on sidecar persistence + /learn endpoint
  ├── ADR-004 (Routing) — depends on /route endpoint + harness.db
  ├── ADR-005 (Token Budget) — depends on sidecar metrics storage
  ├── ADR-006 (Symbol Index) — depends on sidecar startup lifecycle
  └── ADR-007 (Resilience) — depends on all components for degradation hierarchy
       └── ADR-008 (Phasing) — depends on all ADRs for sequencing
            └── ADR-009 (Swarm) — depends on Phase 1 sidecar + learning loop
```

**Valid DAG.** No circular dependencies. ADR-001 is correctly identified as the load-bearing foundation.

---

## Summary of Required Reconciliation

Before implementation, reconcile these conflicts:

1. **Schema:** Use ADR-003's learning table schemas over ADR-001's drafts
2. **symbol_index:** ADR-006 wins — symbols in research.db, embeddings in harness.db
3. **Endpoints:** Merge `/route-outcome` and `/enrich` into existing endpoints. Document the combined 14-endpoint surface.
4. **Startup latency:** Use ADR-005 targets per-component, ADR-001 ceiling end-to-end
5. **Phase numbering:** Clarify that ADR-006's internal phases are sub-steps within harness Phase 2
