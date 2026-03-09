# Implementation Plan — Agent Harness MVP

> **Living document.** Updated after every completed work item. Last updated: 2026-03-09

## Status Legend

| Symbol | Meaning |
|--------|---------|
| `NOT_STARTED` | Work has not begun |
| `IN_PROGRESS` | Actively being implemented |
| `DONE` | Complete, tests passing, exit criteria met |
| `BLOCKED` | Cannot proceed — see notes |
| `SKIPPED` | Intentionally deferred (with reason) |

---

## Review Milestones

Review points where cross-ADR code connects into a demonstrable end-to-end feature. Stop, review, and verify before continuing past each one.

| Milestone | Name | Gate Parts (all must be `DONE`) | What You Demo |
|-----------|------|--------------------------------|---------------|
| **RP1** | Route a task end-to-end | 001.3, 002.1, 002.5, 002.6, 004.1, 004.4, 005.1 | Shell hook fires → `/route` → real router (not fallback) picks model → token-budgeted prompt enrichment → dense `[TAG]` output to stdout. Full request path, no learning yet. |
| **RP2** | Learn from an outcome | RP1 + 001.4, 002.2, 003.1–003.4, 003.6, 004.2, 007.1–007.2 | Post-task hook fires → `/learn` → quality score computed → trajectory stored in SONA → divergence tracked (recommended vs actual) → circuit breakers protect the pipeline. Full feedback loop. |
| **RP3** | Cold-start and replay | RP2 + 003.5, 003.7, 004.9, 008.5–008.8 | ETL seeds from research.db → patterns register as routing priors → replay runs 148 sessions → accuracy ≥60%. This is also the Phase 1 exit gate. |

### RP1 Review Checklist
- [ ] `pre-task.sh` → sidecar → real router → `[TAG]` output (not fallback, confidence > 0.3)
- [ ] Token budget enforced: inject >1000 tokens of enrichment, verify truncation
- [ ] Sidecar unreachable: hook exits 0, no output
- [ ] hooks.json valid and loaded by Claude Code

### RP2 Review Checklist
- [ ] `post-task.sh` → `/learn` → trajectory appears in `sona_trajectories` table
- [ ] Quality scores vary across different outcome types (not all identical)
- [ ] `routing_divergences` populated when actual model ≠ recommended
- [ ] Simulate 6 consecutive failures → circuit breaker opens → verify degraded response
- [ ] Background learning runs async (doesn't block `/learn` response)

### RP3 Review Checklist
- [ ] ETL produces valid trajectories.json from research.db
- [ ] Cold-start seeds SONA with 0.7× discounted confidence
- [ ] After seeding, `/route` uses learned patterns (not just keyword fallback)
- [ ] Replay test passes ≥60% accuracy across 148 sessions
- [ ] No regression on RP1/RP2 checklist items

---

## Phase 1 — Core Learning Loop

**Hypothesis:** A sidecar process can learn from task outcomes and improve routing accuracy to ≥60%.

**Estimated scope:** ~2,600 LOC code + schema + ~1,000 LOC tests

### ADR-001: Sidecar Process Architecture

| Part | Description | Est. LOC | Status | Dependencies | Notes |
|------|-------------|----------|--------|--------------|-------|
| 001.1 | Sidecar HTTP server, lifecycle, PID file, auto-sleep/wake | 150 | `DONE` | None | 2026-03-09: MVP/src/sidecar/server.ts (150 LOC), MVP/src/shared/{types,config,db}.ts, 18 server tests passing. PID file lifecycle, /health, /stats, /route, /learn endpoints. |
| 001.2 | NativeAccelerator — compose @ruvector packages with JS fallbacks | 100 | `DONE` | 001.1 | 2026-03-09: MVP/src/sidecar/native-accelerator.ts (100 LOC), 6 tests passing. 7/8 @ruvector packages detected (router, sona, core, attention, gnn, graph-node, ruvllm). Only rvfWasm missing. |
| 001.3 | Router integration — wrap @ruvector/router | 100 | `DONE` | 001.2 | 2026-03-09: MVP/src/routing/router.ts (190 LOC), 10 tests passing. Native VectorDb HNSW with 15 seeded intent vectors. Keyword fallback for low-confidence. Tracks native vs fallback stats. |
| 001.4 | SONA integration — trajectory recording, reward computation | 100 | `DONE` | 001.2 | 2026-03-09: MVP/src/learning/trajectory.ts (175 LOC), 11 tests passing. Native SonaEngine(384) with beginTrajectory/endTrajectory. Quality per ADR-003. Divergence tracking. Auto-tick every 10 trajectories. |
| 001.5 | Pre-task hook shell script | 30 | `NOT_STARTED` | 001.1 | Calls `/route`, outputs `[TAG]` format |
| 001.6 | Post-task hook shell script | 30 | `NOT_STARTED` | 001.1 | Calls `/learn`, silent fire-and-forget |
| 001.7 | Health endpoint (`/health`) | 30 | `DONE` | 001.1 | 2026-03-09: Included in server.ts — returns level, state, uptime, memoryMb |
| 001.8 | Metrics store — SQLite tables for 10 core metrics | 80 | `DONE` | 001.1 | 2026-03-09: All 8 Phase 1 tables in MVP/src/shared/db.ts, schema test passing |
| 001.9 | Fallback routing — hardcoded route table | 80 | `DONE` | None | 2026-03-09: Keyword-based fallback in server.ts, confidence=0.3, tests passing |

**Exit criteria:**

| Criterion | Status | Evidence |
|-----------|--------|----------|
| Sidecar stays running 30+ minutes | `NOT_TESTED` | |
| `/route` returns valid recommendations | `PASSED` | server.test.ts: 4 routing tests (opus/haiku/sonnet/ambiguous). router.test.ts: 10 tests including native HNSW + keyword fallback. |
| `/learn` records trajectories in SONA | `PASSED` | server.test.ts: "stores trajectory and returns ID" + "increments trajectory count" + divergence tracking. trajectory.test.ts: 11 tests including quality formula, SONA integration, DB persistence. |
| harness.db has correct schema | `PASSED` | server.test.ts: "creates harness.db with all Phase 1 tables" — 8 tables verified |
| <50ms per request, <2s cold startup | `NOT_TESTED` | |

---

### ADR-002: Hook Bridge Design

| Part | Description | Est. LOC | Status | Dependencies | Notes |
|------|-------------|----------|--------|--------------|-------|
| 002.1 | Pre-task hook — call `/route`, output dense `[TAG]` format | 25 | `NOT_STARTED` | 001.1 | Must exit 0 when sidecar unreachable. ◆ RP1: verify hook→sidecar→router round-trip produces valid stdout (not stderr) |
| 002.2 | Post-task hook — call `/learn`, silent fire-and-forget | 25 | `NOT_STARTED` | 001.1 | Must exit 0 always. ◆ RP2: verify hook delivers complete outcome payload (not partial/empty) and produces zero stdout |
| 002.3 | Guard hook — call `/guard` for threat detection | 20 | `NOT_STARTED` | 001.1 | Phase 2 |
| 002.4 | Record hook — silent file access recording | 15 | `NOT_STARTED` | 001.1 | Phase 2 |
| 002.5 | hooks.json — matcher patterns and timeout config | 20 | `NOT_STARTED` | None | ◆ RP1: verify Claude Code loads this config and dispatches to correct hook scripts |
| 002.6 | Dense output formatter — `[TAG] key=value` generation | 40 | `NOT_STARTED` | None | ◆ RP1: verify formatter respects token budget (drops lowest-priority fields first, not truncates mid-value) |
| 002.7 | Token budget integration — enforce 1,000-token ceiling | 30 | `NOT_STARTED` | 005.1 | |
| 002.8 | Shadow mode toggle — query without injecting | 20 | `NOT_STARTED` | 002.1 | Phase 2 |

**Exit criteria:**

| Criterion | Status | Evidence |
|-----------|--------|----------|
| All hooks exit 0 when sidecar unreachable | `NOT_TESTED` | |
| pre-task.sh responds <50ms when healthy | `NOT_TESTED` | |
| Total output per lifecycle <500 tokens | `NOT_TESTED` | |
| post-task.sh records trajectories continuously | `NOT_TESTED` | |

---

### ADR-003: Learning & Feedback Loop

| Part | Description | Est. LOC | Status | Dependencies | Notes |
|------|-------------|----------|--------|--------------|-------|
| 003.1 | Trajectory endpoint handler (`/learn` POST) | 100 | `NOT_STARTED` | 001.1 | Computes quality, stores trajectory |
| 003.2 | Quality score computation — weighted formula | 40 | `NOT_STARTED` | None | findings×0.5 + depth×0.3 + severity×0.2 |
| 003.3 | SONA integration — native endTrajectory() calls | 80 | `NOT_STARTED` | 001.4 | Via NativeAccelerator |
| 003.4 | Background learning cycle — K-means++ extraction | 60 | `NOT_STARTED` | 003.3 | Async, never blocks `/learn`. ◆ RP2: verify patterns appear in sona_patterns after ≥3 trajectories, and `/learn` latency unaffected |
| 003.5 | Cold-start seeding from research.db | 80 | `NOT_STARTED` | 001.1, 008.5 | 0.7× confidence discount. ◆ RP3: verify seeded patterns have discounted confidence and are distinguishable from live-learned patterns |
| 003.6 | harness.db learning tables (DDL + schema) | 80 | `NOT_STARTED` | 001.1 | sona_trajectories, sona_patterns, ewc_state, routing_decisions |
| 003.7 | Router-pattern registration — centroids as intents | 40 | `NOT_STARTED` | 003.4, 001.3 | Connects learning to routing. ◆ RP3: verify registered centroids change `/route` output (same query, different recommendation vs fallback) |

**Exit criteria:**

| Criterion | Status | Evidence |
|-----------|--------|----------|
| Every task completion → ≥1 trajectory in SONA | `NOT_TESTED` | |
| Quality scores distribute [0,1] with variance >0.05 | `NOT_TESTED` | |
| Pattern count increases over first 5 sessions | `NOT_TESTED` | |
| No corruption after simulated Ctrl+C | `NOT_TESTED` | |
| Cold-start seeding <500ms | `NOT_TESTED` | |

---

### ADR-004: Model Routing & Determinism

| Part | Description | Est. LOC | Status | Dependencies | Notes |
|------|-------------|----------|--------|--------------|-------|
| 004.1 | Advisory routing endpoint (`/route`) | 80 | `NOT_STARTED` | 001.3 | Uses @ruvector/hnsw_router. ◆ RP1: verify endpoint returns tier + model + confidence + enrichment slots (not just model name) |
| 004.2 | Divergence tracking — recommended vs actual | 60 | `NOT_STARTED` | 001.8 | routing_divergences table. ◆ RP2: verify divergence rows appear when post-task model ≠ pre-task recommendation, and match rate is queryable |
| 004.3 | Prompt budget assembly — priority-ordered enrichment | 120 | `NOT_STARTED` | 005.1 | Drop semantics when over budget |
| 004.4 | Token estimation — 4-chars/token approximation | 30 | `NOT_STARTED` | None | ◆ RP1: verify estimation feeds into budget enforcement (not just a standalone util) |
| 004.5 | Drift detection — canary instruction | 20 | `NOT_STARTED` | 004.3 | "confirm your assignment" |
| 004.6 | In-flight registry — prevent duplicate work | 50 | `NOT_STARTED` | 001.1 | Map<key, WorkUnit> |
| 004.7 | Hook event dedup — Set<eventId> with 60s TTL | 30 | `NOT_STARTED` | 001.1 | |
| 004.8 | DB write dedup — UPSERT + application-level dedup | 40 | `NOT_STARTED` | 001.1 | |
| 004.9 | Routing prior updates — recompute from divergence | 40 | `NOT_STARTED` | 004.2, 003.7 | ◆ RP3: verify priors shift after divergence feedback (routing accuracy improves over static baseline) |

**Exit criteria:**

| Criterion | Status | Evidence |
|-----------|--------|----------|
| routing_divergences populates after each post-task | `NOT_TESTED` | |
| Canary completion rate ≥95% | `NOT_TESTED` | |
| No duplicate file_reads in research.db after session | `NOT_TESTED` | |
| lines_read updates are idempotent | `NOT_TESTED` | |

---

### ADR-005: Token Budget & Observability

| Part | Description | Est. LOC | Status | Dependencies | Notes |
|------|-------------|----------|--------|--------------|-------|
| 005.1 | Token ceiling enforcement — priority-ordered drops | 60 | `NOT_STARTED` | None | 1,000-token hard ceiling. ◆ RP1: verify ceiling drops lowest-priority slots cleanly (not mid-field truncation) |
| 005.2 | Injection budget breakdown — slot allocation | 40 | `NOT_STARTED` | 005.1 | routing/symbols/session/learning/reserve |
| 005.3 | CLAUDE.md pruning tracker | 30 | `NOT_STARTED` | None | Identify prunable sections per phase |
| 005.4 | Metrics collection — 10 core metrics | 100 | `NOT_STARTED` | 001.8 | 5 from ruv + 5 new |
| 005.5 | Metrics integrity — return null, never fabricate | 40 | `NOT_STARTED` | 005.4 | |
| 005.6 | Memory profiler — component-level breakdown | 50 | `NOT_STARTED` | 001.1 | |
| 005.7 | Auto-sleep handler — 30min idle timeout | 60 | `NOT_STARTED` | 001.1 | State serialization before sleep |
| 005.8 | Memory ceiling enforcement — LRU at 200MB | 40 | `NOT_STARTED` | 005.6 | |
| 005.9 | Metrics CLI — query harness.db | 30 | `NOT_STARTED` | 005.4 | `harness metrics --session N` |
| 005.10 | harness_metrics table DDL | 20 | `NOT_STARTED` | 001.1 | |

**Exit criteria:**

| Criterion | Status | Evidence |
|-----------|--------|----------|
| No session exceeds 1,000-token ceiling in replay | `NOT_TESTED` | |
| Metrics storage handles null values | `NOT_TESTED` | |
| Sidecar memory <100MB typical, <200MB ceiling | `NOT_TESTED` | |
| Auto-sleep triggers at 30min, wakes on request | `NOT_TESTED` | |
| CLI returns all 10 metrics for a session | `NOT_TESTED` | |

---

### ADR-007: Resilience & Multi-Tenancy

| Part | Description | Est. LOC | Status | Dependencies | Notes |
|------|-------------|----------|--------|--------------|-------|
| 007.1 | Health manager — component state tracking, degradation level | 120 | `NOT_STARTED` | 001.7 | |
| 007.2 | Per-component circuit breakers | 80 | `NOT_STARTED` | 007.1 | 5 failures/60s → open, 3 successes → close. ◆ RP2: verify breaker open → `/route` falls back to 001.9 (not error), and `/learn` degrades silently |
| 007.3 | Accuracy-gated routing breaker | 80 | `NOT_STARTED` | 004.2 | 50-decision window, 60% threshold, 10% probe |
| 007.4 | Mock embedding detection — startup sanity | 30 | `NOT_STARTED` | 001.2 | Reject hash-based fallback embeddings |
| 007.5 | Session trajectory buffer — quality-gated aggregation | 60 | `NOT_STARTED` | 003.1 | 0.5 threshold before SONA submission |
| 007.6 | Degradation events logger — structured JSON to stderr | 40 | `NOT_STARTED` | 007.1 | |
| 007.7 | Shared sidecar PID file — advisory flock | 20 | `NOT_STARTED` | 001.1 | Multi-instance coordination |
| 007.8 | Session isolation — QUARANTINE + atomic DELETE | 50 | `NOT_STARTED` | 001.8 | |
| 007.9 | Workflow separation — embedding prefix | 30 | `NOT_STARTED` | 001.3 | `[research]` vs `[coding]` |

**Exit criteria:**

| Criterion | Status | Evidence |
|-----------|--------|----------|
| Level transitions emit correct JSON events | `NOT_TESTED` | |
| Accuracy gate trips at <60%, recovers after probe | `NOT_TESTED` | |
| Bad session quarantine deletes atomically | `NOT_TESTED` | |
| Two concurrent instances share one sidecar | `NOT_TESTED` | |
| All failures degrade gracefully, never block | `NOT_TESTED` | |

---

### ADR-008: ETL Pipeline & Replay Testing (Phase 1 parts only)

| Part | Description | Est. LOC | Status | Dependencies | Notes |
|------|-------------|----------|--------|--------------|-------|
| 008.5 | ETL extract — query research.db, compute quality | 100 | `NOT_STARTED` | None | Output: trajectories.json |
| 008.6 | ETL transform — retroactive agent-type labeling | 80 | `NOT_STARTED` | 008.5 | FACADE→facade-detector, etc. 0.7× discount |
| 008.7 | ETL load — seed SONA on sidecar startup | 30 | `NOT_STARTED` | 001.4, 008.6 | |
| 008.8 | Offline replay test — 148 sessions, ≥60% accuracy | 200 | `NOT_STARTED` | All Phase 1 | **Phase 1 exit gate** · ◆ RP3: this IS the review — accuracy must beat cold-start-only baseline |

**Exit criteria:**

| Criterion | Status | Evidence |
|-----------|--------|----------|
| ETL extracts valid trajectories from research.db | `NOT_TESTED` | |
| Transform labels match ADR-008 agent-type mapping | `NOT_TESTED` | |
| Replay achieves ≥60% routing accuracy | `NOT_TESTED` | **PHASE 1 GATE** |

---

## Phase 2 — Code-Aware Routing

**Hypothesis:** Routing quality improves to ≥70% with code context (symbol index + EWC).

**Estimated scope:** ~550 LOC code + tests

### ADR-006: Symbol Index & Code Intelligence

| Part | Description | Est. LOC | Status | Dependencies | Notes |
|------|-------------|----------|--------|--------------|-------|
| 006.1 | Incremental rebuild — git-diff change detection | 50 | `NOT_STARTED` | 001.1 | At session start |
| 006.2 | Symbol deletion & refresh for changed files | 30 | `NOT_STARTED` | 006.1 | |
| 006.3 | Last-indexed commit tracking in harness.db | 20 | `NOT_STARTED` | 001.8 | |
| 006.4 | Import extraction — parse imports, populate table | 40 | `NOT_STARTED` | 006.1 | |
| 006.5 | Symbol manifest formatter — top-10 in ~400 tokens | 30 | `NOT_STARTED` | 006.1 | Priority 5 in D12 budget |
| 006.6 | Auto-dependency population from symbol_imports | 30 | `NOT_STARTED` | 006.4 | |

**Exit criteria:**

| Criterion | Status | Evidence |
|-----------|--------|----------|
| Incremental rebuild <5s for 50-file diffs | `NOT_TESTED` | |
| Symbol manifests fit ~400-token budget | `NOT_TESTED` | |
| FK integrity maintained (CASCADE deletes) | `NOT_TESTED` | |

---

### ADR-009: Swarm Coordination & Agent Registry — DEFERRED (Phase 4, per ADR-010)

> All 009.x parts are deferred until Phase 3 exit criteria are met. Original swarm ADRs preserved at `/home/snoozyy/adrs-original-with-swarm/`. Do not start this work.

---

### ADR-002/008: Phase 2 Additions

| Part | Description | Est. LOC | Status | Dependencies | Notes |
|------|-------------|----------|--------|--------------|-------|
| 002.3 | Guard hook — `/guard` threat detection | 20 | `NOT_STARTED` | 001.1 | |
| 002.4 | Record hook — file access recording | 15 | `NOT_STARTED` | 001.1 | |
| 002.8 | Shadow mode toggle | 20 | `NOT_STARTED` | 002.1 | |
| 008.AI | AIDefence consolidation — adopt ThreatDetectionService | ~100 | `NOT_STARTED` | 001.1 | 25 regex, fix lastIndex bug, strip dead types |

---

## Phase 3 — Hardening & Optimization

Not broken down yet. Defer until Phase 2 exit gate passes.

| Item | Description | Status |
|------|-------------|--------|
| Agent Booster WASM bypass | Trivial edit shortcut | `NOT_STARTED` |
| MoE scoring via @ruvector/attention | Multi-factor routing | `NOT_STARTED` |
| Graph-node dependency routing | @ruvector/graph-node | `NOT_STARTED` |
| Workflow separation by embedding prefix | Research vs coding tables | `NOT_STARTED` |
| Worker daemon for SONA consolidation | Background processing | `NOT_STARTED` |
| Performance benchmarking (50+ sessions) | Measure actual ROI | `NOT_STARTED` |

**Phase 3 exit gate:** 50+ sessions stable, learned routing beats baseline by ≥10pp.

## Phase 4 — Swarm Coordination (DEFERRED per ADR-010)

Blocked until Phase 3 exit criteria met. See ADR-009 and `/home/snoozyy/adrs-original-with-swarm/`.

---

## Dependency Graph (Phase 1 critical path)

```
001.1 (sidecar server)
  ├── 001.2 (NativeAccelerator)
  │     ├── 001.3 (router) ──→ 004.1 (/route endpoint)
  │     └── 001.4 (SONA) ──→ 003.3 (SONA integration)
  ├── 001.5 (pre-task hook) ──→ 002.1 (hook script)
  ├── 001.6 (post-task hook) ──→ 002.2 (hook script)
  ├── 001.7 (health) ──→ 007.1 (health manager)
  ├── 001.8 (metrics store) ──→ 005.4 (metrics collection)
  └── 001.9 (fallback routing)

003.6 (learning tables) ──→ 003.1 (trajectory handler) ──→ 003.2 (quality score)
003.4 (background learning) ──→ 003.7 (pattern registration) ──→ 004.9 (prior updates)
003.5 (cold-start) ──→ 008.5-7 (ETL pipeline)

005.1 (token ceiling) ──→ 004.3 (prompt budget) ──→ 004.5 (drift detection)

007.1-2 (health + breakers) ──→ 007.3 (accuracy gate) ──→ needs 004.2 (divergence data)

008.8 (replay test) ──→ ALL Phase 1 parts (exit gate)
```

---

## Change Log

| Date | What Changed | Parts Affected | Author |
|------|-------------|----------------|--------|
| 2026-03-09 | Initial plan created from ADR analysis | All | Setup |
| 2026-03-09 | 001.1 + 001.7 + 001.8 + 001.9 done — sidecar server, health, schema, fallback routing | ADR-001 | MVP scaffold + implementation |
| 2026-03-09 | 001.2 done — NativeAccelerator with Promise.allSettled, 6/8 native packages detected, JS fallbacks for router/sona/ewc | ADR-001 | Implementation |
| 2026-03-09 | Full rebuild: 001.1-001.4 done. Server (150 LOC), NativeAccelerator (100 LOC), Router (190 LOC), Trajectory (175 LOC). 45 tests passing, build clean. 7/8 native packages. | ADR-001, ADR-003, ADR-004 | Implementation |
