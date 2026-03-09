# ADR Completeness Review — Agent Harness MVP

**Date:** 2026-03-09
**Reviewer:** Claude Opus 4.6
**Scope:** ADR-001 through ADR-009 + DDD Bounded Context Map
**Source:** `/home/snoozyy/ruvnet-research/agent-harness-architecture/adr-drafts/`
**Cross-referenced against:** `/home/snoozyy/agent-harness-mvp/CLAUDE.md` (ground truth from ruvnet-research audit)

---

## Verdict

**This is a complete architectural specification for MVP. You can build from this.**

No need to go back to the drawing board. The 38-question research foundation produces ADRs where every decision traces to verified source code, not speculation. There are specific gaps (documented below), but none block Phase 1 if resolved during implementation.

---

## Coverage Matrix

### ADR-by-ADR Assessment

| ADR | Title | LOC (est.) | Assessment | Grade |
|-----|-------|-----------|------------|-------|
| 001 | Sidecar Process Architecture | ~600 | Complete. Lifecycle, endpoints, two-DB split, state ownership all specified. | A |
| 002 | Hook Bridge Design | ~60 shell / sidecar handles logic | Complete. 8-hook surface defined, ADR-1 scoped to 2 load-bearing hooks. Token budgets per hook. | A |
| 003 | Learning & Feedback Loop | ~200 | Complete. The E15 fix (broken SONA wiring) is the single most important deliverable. Lock-free concurrency, cold-start seeding, interruption safety all covered. | A |
| 004 | Model Routing & Determinism | ~300 | Complete. Advisory routing with divergence learning. Three-layer idempotency. Prompt budget with drop semantics. | A |
| 005 | Token Budget & Observability | ~200 | Complete. 1,000-token ceiling, 10 honest metrics, resource bounds, CLAUDE.md pruning plan. | A |
| 006 | Symbol Index & Code Intelligence | ~180 | Complete. Git-diff incremental, E16 revision (symbols stay in research.db), phased import extraction. | A |
| 007 | Resilience & Multi-Tenancy | ~280 | Complete. 5-level degradation hierarchy, accuracy-gated circuit breaker (K34), session isolation, multi-instance coordination. Most sophisticated ADR. | A |
| 008 | Phasing, Migration & Convergence | ~350 | Complete. Four phases with exit criteria, ETL pipeline, V3 convergence plan, CLAUDE.md transition strategy. | A |
| 009 | Swarm Coordination & Agent Registry | ~340 | Complete. Agent type specs, swarm-level token budgets, auto-synthesis triggers, meta-strategy learning. Correctly adopts v3 primitives (~14K LOC) rather than rebuilding. | A |

### DDD Bounded Context Map

5 contexts identified (Hook Bridge, Sidecar Core, Learning, Routing, Index). Correctly maps to @ruvector package boundaries. Relationship types (Conformist, Customer-Supplier, Shared Kernel) are appropriate.

---

## Critical Gaps (2 of 3 Resolved)

### Gap 1: @ruvector Package Dependency Strategy — RESOLVED

~~Every ADR assumes `@ruvector/{sona,router,core,ruvllm,attention,gnn,graph-node}` NAPI bindings exist and work.~~

**Verified 2026-03-09:** All 7 packages are published on npm with native platform binaries. Dry-run install succeeds.

| Package | Version | Status |
|---------|---------|--------|
| `@ruvector/sona` | 0.1.5 | npm, linux-x64-gnu + linux-x64-musl binaries |
| `@ruvector/router` | 0.1.28 | npm, linux-x64-gnu binaries |
| `@ruvector/core` | 0.1.30 | npm, linux-x64-gnu binaries |
| `@ruvector/ruvllm` | 2.5.2 | npm (Phase 2) |
| `@ruvector/attention` | 0.1.31 | npm (Phase 2) |
| `@ruvector/gnn` | 0.1.25 | npm (Phase 2) |
| `@ruvector/graph-node` | 2.0.2 | npm (Phase 2) |

**Remaining note:** Platform binaries verified for linux-x64 only. ARM Mac and Windows binaries not yet tested — but this is not MVP-blocking (development is on Linux).

### Gap 2: ONNX Model Acquisition — RESOLVED

~~No decision about model bundling/download.~~

**Verified 2026-03-09:** `@xenova/transformers` v2.17.2 is on npm (also `@huggingface/transformers` v3.8.1 as newer fork).

**Decision:** Download on first sidecar start via `@xenova/transformers` (handles model caching automatically). Fall back to hash embeddings if download fails. ADR-007's `verifyEmbeddingQuality` detects which mode is active.

### Gap 3: Path Security / Input Validation — Not Covered

The CLAUDE.md identifies Path Security as a **Tier 1 production-quality** component from agentdb (path traversal prevention, atomic writes, symlink detection). No ADR addresses:

- Input validation on `/route` and `/learn` endpoints
- File path sanitization for symbol index queries
- Whether `$HARNESS_PORT` should be externally accessible (it shouldn't)
- Request size limits on the HTTP server

**Risk level:** MEDIUM. The sidecar runs on localhost only, limiting attack surface. But it processes untrusted input from hook stdin (which comes from Claude Code's tool invocations).

**Recommended action:** Add localhost-only binding enforcement and basic JSON schema validation to the sidecar endpoints. Port the atomic-write pattern from agentdb for harness.db writes.

---

## Important Gaps (Should Address, Not Blocking)

### Gap 4: Development Testing Strategy

F19's three-tier strategy (offline replay, shadow, A/B) is *validation*, not *development testing*. Missing:

- Unit test strategy for sidecar modules
- Integration test approach for sidecar ↔ @ruvector packages
- Mock strategy for testing without native packages
- CI pipeline specification

ADR-008 explicitly says "We do NOT need full CI/CD test suite for the harness MVP" — but you need *some* way to test ~600 LOC of Phase 1 without replaying 148 sessions every time.

**Recommended action:** Use Vitest (per CLAUDE.md tech stack). Mock `@ruvector/*` packages at the NativeAccelerator boundary. Write unit tests for quality score computation, token budget enforcement, and circuit breaker logic.

### Gap 5: Installation / Distribution

No specification for how a user gets this running. The harness requires:
- A Node.js sidecar process with native NAPI dependencies
- Shell hook scripts wired into Claude Code's `settings.json`
- A SQLite database created on first run
- An ETL step reading research.db

There's no `harness install` command, no setup script, no "first 5 minutes" experience.

**Recommended action:** Create a `scripts/install.sh` that:
1. Runs `npm install` in the harness directory
2. Copies hook scripts to `~/.claude/hooks/`
3. Patches Claude Code's `settings.json` with hook configurations
4. Runs the ETL script if research.db is found
5. Starts the sidecar and verifies `/health`

### Gap 6: Logging / Debugging

ADR-007 emits structured JSON to stderr. ADR-005 stores metrics in SQLite. But there's no unified logging strategy:
- No log levels (debug/info/warn/error)
- No log rotation for long-running sidecar
- No way to answer "why did the sidecar route this task to haiku?" without querying SQLite

**Recommended action:** Structured JSON logging to stderr with configurable log level. One-line-per-event format matching ADR-007's degradation events.

---

## Non-Critical Notes

### Mentioned But Not Committed

| Item | Where Mentioned | Status |
|------|----------------|--------|
| `harness-client` compiled binary | ADR-002 "Evolution Path" | Hinted as Phase 2 replacement for shell+curl. No commitment needed yet. |
| Formal API contract (OpenAPI) | Not mentioned | Would help if others build against the sidecar. Not MVP-blocking. |
| Windows support | Never mentioned | Shell scripts + NAPI binaries assume Unix. If it's Linux/Mac only, state it explicitly. |
| Config Manager cascade | CLAUDE.md Tier 1 | Implicit in sidecar startup but no formal config ADR. The sidecar uses environment variables (`$HARNESS_PORT`) and has sensible defaults — sufficient for Phase 1. |

### Cross-Reference: CLAUDE.md Tier 1 Components vs ADR Coverage

| Tier 1 Component | Covered? | ADR | Notes |
|-------------------|----------|-----|-------|
| Product Quantization | Deferred | 008 (Phase 4, GNN compress) | Correct — not needed until scale |
| Enhanced Embeddings | Covered | 003, 007 | Via ONNX embedder with fallback |
| AttentionService (4 mechanisms) | Deferred | 008 (Phase 3, MoE scoring) | Correct — enrichment, not core |
| Path Security | **NOT COVERED** | — | See Gap 3 above |
| Config Manager | Implicit | 001 (env vars + defaults) | Sufficient for Phase 1 |
| Health Monitor | Covered | 007 | 5-level degradation hierarchy |
| EmbeddingCache | Covered | 001, 003 | In-memory + SQLite persistence |
| Multi-Provider Router | Replaced | 003, 004 | Single `@ruvector/router` |
| Embedding Service | Covered | 003, 007 | ONNX + hash fallback |
| SIMD Vector Ops | Implicit | 001 | Via `@ruvector/core` NAPI |

### Cross-Reference: CLAUDE.md Tier 3 Anti-Patterns vs ADR Mitigation

| Anti-Pattern | Mitigated? | How |
|-------------|-----------|-----|
| Feature-gating critical functionality off by default | Yes | ADR-001: `Promise.allSettled` with JS fallbacks; ADR-007: degradation hierarchy |
| Dead code not wired into module system | Yes | ADR-008: "the single most damaging disconnect" fix — learning loop finally wired |
| Passing `undefined` for required constructor params | Yes | ADR-008: "1-arg constructor per NAPI binding" — read the Rust source |
| Hardcoded lists that should be auto-generated | Partially | ADR-009: agent type specs in DB, but initial seed is still hardcoded |
| Duplicate files with identical content | Yes | Single `@agent-harness` package eliminates the 4-repo spread |
| Simulation-only validation | Yes | ADR-005: "All metrics MUST be measured from real data. If unavailable, return null." |

---

## Phase 1 Build Readiness Checklist

Before writing Phase 1 code:

- [x] Verify `npm install @ruvector/sona` works — **v0.1.5 on npm** (Gap 1)
- [x] Verify `npm install @ruvector/router` works — **v0.1.28 on npm** (Gap 1)
- [x] Verify `npm install @ruvector/core` works — **v0.1.30 on npm** (Gap 1)
- [x] Decide ONNX model strategy — **download-on-first-run via `@xenova/transformers` v2.17.2** (Gap 2)
- [ ] Add localhost-only binding to sidecar HTTP server (Gap 3)
- [ ] Set up Vitest with @ruvector mocks (Gap 4)

Phase 1 is buildable. Total Phase 1 scope: ~600 LOC, 2 hook scripts, 6 HTTP endpoints, 7 SQLite tables.

---

## Summary

| Question | Answer |
|----------|--------|
| Is this a complete product? | **Yes, architecturally.** 9 ADRs cover all decision domains. |
| Must we go back to the drawing board? | **No.** The research foundation is solid. Gaps are implementation details, not architectural flaws. |
| Can we actually try this? | **Yes. All package dependencies verified on npm.** |
| Which critical point did we forget? | **Path security (Gap 3) — the only unresolved critical gap.** |
| Are we feature-complete for MVP? | **Yes for Phase 1 scope.** The phasing strategy (ADR-008) correctly defers non-essential features. |
