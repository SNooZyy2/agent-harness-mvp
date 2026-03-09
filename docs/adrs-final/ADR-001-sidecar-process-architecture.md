# ADR-001: Sidecar Process Architecture

**Status:** Proposed
**Date:** 2026-03-08
**Deciders:** Engineering
**Related:** ADR-002 (Hook Bridge), ADR-003 (Learning Loop), ADR-005 (Token Budget), ADR-007 (Resilience)
**Derived from:** Questions A1, A2, A3, E14, E16

---

## Context

The current agent harness is distributed across 4 repositories (claude-flow, agentic-flow, agentdb, ruvector) with no unified runtime. When Claude Code fires a hook, the execution path is:

```
Claude Code hook → shell script → npx agentic-flow@alpha hooks <cmd> → cold Node.js process
```

**Verified current state** (from source repos):

1. **Per-call process spawning.** Hook shell scripts (e.g., `guidance-hook.sh:8`) call `npx agentic-flow@alpha hooks route "$2"`, spawning a fresh Node.js process for every hook invocation. Settings.json confirms this pattern across 7 hook configurations, each calling either `npx claude-flow@alpha hooks ...` or `node .../cli.js hooks ...` with `2>/dev/null || true` fallback.

2. **Disconnected native bridge.** `NativeAccelerator` (489 LOC, `agentic-flow/packages/agentdb/src/backends/rvf/NativeAccelerator.ts`) lazy-loads 11 @ruvector packages via `Promise.allSettled` with JS fallbacks for every operation — but no hook path ever reaches it. Hooks call CLI dispatch; NativeAccelerator lives in AgentDB's backend layer.

3. **Broken learning loop.** Post-task hooks were designed to feed trajectories into SONA for continuous learning (per `trajectory.rs:123`, `TrajectoryBuilder`; per `trajectory.rs:13`, lock-free `ArrayQueue<QueryTrajectory>` via crossbeam). In practice, `hook-handler.cjs` (229 LOC) dispatches to local helper stubs that never invoke `SonaEngine`. SONA has processed exactly 1 trajectory across the entire system lifetime.

4. **Redundant routing systems.** 7 competing routing implementations exist (`router.cjs`, `ModelRouter`, `EnhancedModelRouter`, `SemanticRouter` TS, `TinyDancerRouter`, `RuvLLMOrchestrator`, `@ruvector/router`) — only 1 genuine (the native `@ruvector/router` with Rust HNSW + semantic embedding). The 6 TS implementations include brute-force O(N) cosine similarity that self-documents as "HNSW index simulation."

5. **103 Rust crates available.** The ruvector workspace contains 103 crates, of which 12 are imported in NativeAccelerator. The core 8 needed for the harness (`sona`, `router`, `core`, `ruvllm`, `attention`, `gnn`, `graph-node`, `rvf`) are all compiled and functional via NAPI bindings.

**The cost of doing nothing:** Every hook invocation pays 500–3000ms for process spawn + npm resolution + package loading. The learning loop remains broken. Native algorithms sit unused behind a TypeScript wall that no hook path penetrates.

---

## Decision

**Deploy a persistent HTTP sidecar process that holds all @ruvector packages in memory, replaces per-call process spawning, and closes the learning loop.**

The sidecar is a single Node.js process that:
1. Loads `NativeAccelerator` once at startup (composing 8 @ruvector NAPI packages)
2. Exposes 6 HTTP endpoints on localhost for hook consumption
3. Owns `harness.db` (SQLite WAL) as the single writer for all harness state
4. Reads `research.db` (agent-owned) for reward signal computation — never writes
5. Auto-sleeps after 30 minutes idle; wakes on next hook call
6. Degrades gracefully through 5 levels when components fail (see ADR-007)

---

## Architecture

### Process Model

```
┌──────────────────────────────────────────────────────────────────────┐
│                        SIDECAR PROCESS                               │
│                     (persistent Node.js)                             │
│                                                                      │
│  ┌────────────────────────────────────────────────────────────────┐  │
│  │  NativeAccelerator (489 LOC, singleton)                        │  │
│  │                                                                │  │
│  │  Promise.allSettled([                                          │  │
│  │    loadSimd(),              // @ruvector/rvf-wasm (NOT INSTALLED — JS fallback) │  │
│  │    loadWasmVerify(),        // @ruvector/rvf-wasm (NOT INSTALLED — JS fallback) │  │
│  │    loadWasmQuantization(),  // @ruvector/rvf-wasm (NOT INSTALLED — JS fallback) │  │
│  │    loadWasmStore(),         // @ruvector/core                  │  │
│  │    loadNativeAttention(),   // @ruvector/attention             │  │
│  │    loadNativeTensorCompress(), // @ruvector/gnn               │  │
│  │    loadRouterPersistence(), // @ruvector/router                │  │
│  │    loadSonaExtended(),      // @ruvector/sona                 │  │
│  │    loadGraphCapabilities(), // @ruvector/graph-node            │  │
│  │    loadCoreBatch(),         // @ruvector/core                  │  │
│  │    loadEwcManager(),        // @ruvector/ruvllm                │  │
│  │  ])                                                            │  │
│  └────────────────────────────────────────────────────────────────┘  │
│                                                                      │
│  HTTP Server (localhost:$HARNESS_PORT)                                │
│  Phase 1:                                                            │
│  ├── POST /route        → SemanticRouter.query() + enrichment        │
│  ├── POST /learn        → SonaEngine.record() + divergence tracking  │
│  ├── GET  /stats        → aggregate metrics from all components      │
│  └── GET  /health       → component status + degradation level       │
│  Phase 2 (see Combined Endpoint Surface below):                      │
│  ├── +6 core endpoints (/guard, /record, /init, /shutdown, etc.)     │
│  └── Swarm endpoints deferred to Phase 3+ (per ADR-009/ADR-010)      │
│                                                                      │
│  State (harness.db, SQLite WAL, single-writer)                       │
│  ├── sona_trajectories (schema: ADR-003)                             │
│  ├── sona_patterns (schema: ADR-003)                                 │
│  ├── routing_decisions (schema: ADR-003)                             │
│  ├── routing_divergences (schema: ADR-004)                           │
│  ├── ewc_state (schema: ADR-003, Phase 2)                            │
│  ├── hnsw_snapshot (serialized index, BLOB)                          │
│  ├── harness_metrics                                                 │
│  ├── metadata (key-value bookkeeping)                                │
│  └── symbol_embeddings (Phase 2, per ADR-006)                        │
│                                                                      │
│  Read-only access: research.db (files, findings, sessions)           │
└──────────────────────────────────────────────────────────────────────┘

          ▲                                    ▲
          │ HTTP localhost                      │ read-only
          │ (--max-time 2 || true)             │ SQLite WAL
          │                                    │
┌─────────┴──────────┐              ┌──────────┴───────────┐
│  Hook Bridge       │              │  research.db         │
│  (pre-task.sh,     │              │  (agent-owned)       │
│   post-task.sh)    │              │                      │
│  ~60 LOC total     │              │  Written by Claude   │
└─────────┬──────────┘              │  Code Task agents    │
          │ shell hooks             └──────────────────────┘
          │
┌─────────┴──────────┐
│  Claude Code       │
│  (host process)    │
└────────────────────┘
```

### Why HTTP Localhost

Four transport options were evaluated:

| Transport | Verdict | Reason |
|-----------|---------|--------|
| **HTTP localhost** | **Selected** | Universal, debuggable with curl, no lifecycle coupling. Port collision mitigated via PID file. |
| stdio | Rejected | Couples sidecar lifecycle to parent — sidecar dies when Claude Code exits, violating the persistence requirement (per H26). |
| Unix socket | Deferred | Good optimization for Linux/Mac, but HTTP works everywhere. Revisit when platform-specific tuning is warranted. |
| Named pipe | Rejected | Complex setup, no built-in request/response semantics. |

The MCP daemon in claude-flow already proves this pattern works — `mcp.ts:84-89` implements daemon mode with `mcp.ts:205` exposing a `/health` endpoint on HTTP. Per A2, the sidecar should **not** be built from scratch — it adapts the existing MCP daemon pattern (HTTP transport, health checks, auto-recovery) and reuses the worker daemon architecture (755 LOC, 12 types, staggered scheduling).

### Package Consolidation

**Current state:** Functionality spread across 4 repos with 7 competing routing implementations (only 1 genuine), 100+ MCP tools, and 7 `execSync` CLI proxies.

**Target state:** Single `@agent-harness` package.

```
@agent-harness/
├── src/
│   ├── sidecar.ts          # HTTP server, lifecycle, health
│   ├── accelerator.ts      # NativeAccelerator pattern (compose @ruvector packages)
│   ├── router.ts           # SemanticRouter wrapper (delegates to @ruvector/router)
│   ├── learner.ts          # SONA trajectory recording + reward computation
│   ├── scanner.ts          # Input/output threat + PII scanning (from @claude-flow/aidefence)
│   ├── index.ts            # Symbol index queries (delegates to @ruvector/core)
│   ├── degradation.ts      # 5-level hierarchy, circuit breakers
│   └── db.ts               # harness.db schema, migrations, single-writer enforcement
├── hooks/
│   ├── pre-task.sh         # ~30 LOC: curl POST /route
│   └── post-task.sh        # ~30 LOC: curl POST /learn
├── package.json            # depends on @ruvector/{sona,router,core,ruvllm,attention,gnn,graph-node}
└── harness.db              # created on first run
```

**Estimated total:** ~600 LOC for ADR-1 MVP scope (per F17), growing to ~900 LOC for the full harness package (per A3).

**What gets eliminated:**
- 6 TypeScript routing systems — `router.cjs`, `ModelRouter`, `EnhancedModelRouter`, `SemanticRouter` TS, `TinyDancerRouter`, `RuvLLMOrchestrator` (replaced by single `@ruvector/router` native call)
- CLI subcommand dispatch (replaced by 6 HTTP endpoints)
- 7 `execSync` CLI proxies (replaced by in-process calls)
- 100+ MCP tools (replaced by 6 focused endpoints)
- Per-call `npx` spawning (replaced by persistent process)

**What we keep from ruv's design** (per A-answers):

| Component | LOC | Why Kept |
|-----------|-----|----------|
| `intelligence.cjs` PageRank memory | 916 | Works standalone; K33 Level 1 degradation fallback |
| `ModelRouter` complexity analysis | 688 | Keyword-based tier selection (haiku/sonnet/opus) — useful baseline |
| `EnhancedModelRouter` Agent Booster bypass | — | Genuine WASM transforms for trivial edits |
| `TensorCompress` tiered compression | — | 5-tier access-frequency compression for memory management |
| Worker daemon architecture | 755 | 12 types, concurrency control, headless fallback, staggered scheduling |
| MCP daemon mode | — | HTTP/WebSocket transport, health checks, auto-recovery — this IS the sidecar pattern |
| Graceful fallback pattern | — | `try { require('@ruvector/sona') } catch { /* fallback */ }` — essential for distribution |
| Dual-backend persistence | — | better-sqlite3 + sql.js WASM for cross-platform support |
| Latency budgets | — | <200ms init, <15ms query, <2ms record, <500ms consolidate — adopted as targets |
| `NativeAccelerator` lazy-load pattern | 489 | Composes 8 @ruvector packages with JS fallbacks |
| Hook bridge protocol | — | Claude Code's only automatic integration point |
| Pre/Post Task wrapping pattern | — | Correct architecture — can't replace Task |
| `ThreatDetectionService` | 468 | 25 regex patterns, NFKC normalization, confidence adjustment — production-quality input/output scanning (from `@claude-flow/aidefence`) |
| PII detection patterns | — | 6 patterns (email, SSN, CC, API keys, GH tokens, passwords) — requires `lastIndex=0` fix before adoption |

---

## State Ownership

### Two-Database Architecture (per E16, revised by I29)

| Database | Owner | Writer | Contents |
|----------|-------|--------|----------|
| `harness.db` | Sidecar | Sidecar only | Routing decisions, SONA trajectories + patterns, EWC state, HNSW snapshots, metrics, symbol embeddings (Phase 2), metadata. Schema for learning tables defined in ADR-003. |
| `research.db` | Research agents | Claude Code Task agents only | Files, findings, sessions, domains, dependencies |

**Cross-database rule:** The sidecar reads `research.db` via SQLite WAL (concurrent read is safe) to compute reward signals from findings quality. It never writes to `research.db`. Research agents never touch `harness.db`.

**Why two databases, not one:**

1. **Different write patterns.** Research agents burst-write (5 simultaneous agents via Task tool). Sidecar writes one routing decision at a time. Merging into one DB risks write contention.

2. **Different lifecycle.** `research.db` is a project knowledge base — backed up, migrated, queried by scripts. `harness.db` is learning state — can be deleted and rebuilt from cold-start seeding (per C10).

3. **Independent schema evolution.** Harness schema may change per release; research DB must persist across harness upgrades.

### State Persistence Strategy

| State | Storage | Write Frequency | Recovery |
|-------|---------|-----------------|----------|
| SONA trajectories | `sona_trajectories` table | Every post-task hook | Replay from table on restart |
| Routing decisions | `routing_decisions` table | Every pre-task hook | Query history on restart |
| EWC Fisher matrices | `ewc_state` table (BLOB) | On consolidation (~every 10 trajectories) | Load BLOB on restart |
| HNSW index | Memory (primary) + `hnsw_snapshot` (BLOB) | On sleep/shutdown | Deserialize from snapshot on wake |
| Harness metrics | `harness_metrics` table | Every event | Append-only, no recovery needed |
| Symbol embeddings | `symbol_embeddings` table (Phase 2) | On git-diff rebuild (session start) | Regenerate from research.db symbols |

### harness.db Schema

> **Note:** Learning-related table schemas (`sona_trajectories`, `sona_patterns`, `ewc_state`, `routing_decisions`) are authoritatively defined in **ADR-003**. ADR-003 was written with deeper understanding of the SONA API and supersedes the draft schemas originally proposed here.
>
> Symbol structural data (`symbols` table) stays in **research.db** per ADR-006 (revising E16). Only `symbol_embeddings` lives in harness.db.

```sql
-- Learning tables: see ADR-003 for authoritative schemas
-- sona_trajectories (ADR-003): trajectory_id INTEGER, quality REAL, model TEXT, task_description TEXT
-- sona_patterns (ADR-003): pattern clustering state
-- routing_decisions (ADR-003): trajectory_id INTEGER, recommended_model TEXT, actual_model TEXT, basis TEXT
-- ewc_state (ADR-003): single-row CHECK(id=1), fisher_diagonal BLOB, parameter_means BLOB

CREATE TABLE hnsw_snapshot (
  id INTEGER PRIMARY KEY,
  index_data BLOB NOT NULL,          -- Serialized HNSW graph
  vector_count INTEGER,
  dimensions INTEGER DEFAULT 384,
  snapshot_timestamp TEXT NOT NULL
);

CREATE TABLE harness_metrics (
  id INTEGER PRIMARY KEY,
  session_id INTEGER,
  metric_name TEXT NOT NULL,
  metric_value REAL,
  metadata TEXT,                     -- JSON
  timestamp TEXT NOT NULL
);

-- Generic key-value for sidecar bookkeeping (per ADR-006)
CREATE TABLE metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Symbol embeddings only (structural symbols stay in research.db per ADR-006)
-- Phase 2 scope
CREATE TABLE symbol_embeddings (
  symbol_id INTEGER PRIMARY KEY,     -- matches research.db symbols.id
  embedding BLOB NOT NULL,           -- 384-dim Float32Array
  last_computed TEXT NOT NULL
);
```

### Combined Endpoint Surface (reconciled across ADRs)

The full sidecar endpoint surface is 14 endpoints across all phases:

| Phase | Endpoints | Source ADR |
|-------|-----------|------------|
| Phase 1 | `POST /route`, `POST /learn`, `GET /health`, `GET /stats` | ADR-001, ADR-002 |
| Phase 2 | `POST /guard`, `POST /record`, `POST /init`, `POST /shutdown`, `GET /query`, `POST /consolidate` | ADR-001, ADR-002 |
| Phase 3+ (Deferred) | `POST /swarm/init`, `POST /swarm/route`, `POST /swarm/complete`, `GET /swarm/status` | ADR-009 (Deferred per ADR-010) |

ADR-004's originally proposed `/route-outcome` is merged into `/learn` (divergence tracking is a computation within the learn handler). ADR-004's `/enrich` is merged into `/route` (the route response already includes enrichment data per ADR-002's output format).

### Cross-DB Query Pattern (per E16)

The sidecar reads `research.db` for reward signal computation — a read-only cross-DB join:

```typescript
const researchDb = new Database('research.db', { readonly: true });
const harnessDb = new Database('harness.db');

function computeReward(sessionId: number, trajectoryId: string): number {
  const findings = researchDb.prepare(`
    SELECT severity, COUNT(*) as count FROM findings
    WHERE session_id = ? GROUP BY severity
  `).all(sessionId);

  const qualityScore = findings.reduce((sum, f) => {
    const weight = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, INFO: 1 }[f.severity] || 0;
    return sum + weight * f.count;
  }, 0);

  return Math.min(1.0, qualityScore / 20);
}
```

The sidecar NEVER writes to `research.db`. Cross-DB information flows through HTTP responses — Claude (the orchestrator) decides whether to act on it.

### Migration from `.swarm/` State Files

For projects migrating from the existing claude-flow state layout:

```bash
harness migrate --from-swarm .swarm/ --to harness.db
```

This reads `model-router-state.json` (100+ routing decisions), `sona-patterns.json` (1 pattern), and `ewc-fisher.json` (Fisher matrices, if present) into the consolidated schema. After migration, `.swarm/*.json` files can be archived.

---

## Lifecycle

### Startup

```
1. Check PID file → if sidecar already running, verify health, exit
2. Open harness.db (create schema if first run)
3. Initialize NativeAccelerator via Promise.allSettled (load 11 @ruvector modules)
4. For each failed module: log warning, set JS fallback, adjust degradation level
5. Load HNSW snapshot from harness.db (if exists)
6. Load SONA patterns from sona_trajectories (if exists)
7. If cold start (no trajectories): seed from research.db sessions with 0.7x confidence discount (per C10, L35)
8. Bind HTTP server to localhost:$HARNESS_PORT
9. Write PID file
10. Ready
```

### Sleep / Wake (per H26)

```
Idle 30 min → sleep:
  1. Flush HNSW index to hnsw_snapshot (BLOB)
  2. Flush any in-flight trajectories to sona_trajectories (per G23)
  3. Release ONNX model memory
  4. Close HTTP server
  5. Keep process alive (minimal memory footprint)

Next hook call → wake:
  1. Re-bind HTTP server
  2. Reload HNSW snapshot
  3. Reload NativeAccelerator (lazy, on first use)
  4. Resume
```

### Shutdown

```
1. Flush all in-flight state (atomic — per G23)
2. Write final HNSW snapshot
3. Close harness.db
4. Remove PID file
5. Exit
```

### Resource Budget (per H26)

| Metric | Target | Ceiling |
|--------|--------|---------|
| Memory (running) | ~80 MB | 200 MB |
| Memory (sleeping) | ~10 MB | 20 MB |
| Startup time | <2s | 5s |
| Per-request latency | <50ms | 200ms |
| Idle timeout | 30 min | Configurable |

---

## Implementation Path

### Phase 1: Sidecar Shell (ADR-1 scope, per F17)

Deliver the minimum viable sidecar: HTTP server + NativeAccelerator composition + 2 hook scripts + harness.db schema. No learning loop yet — just the process infrastructure.

**Deliverables:**
- `sidecar.ts`: HTTP server, lifecycle, PID file
- `accelerator.ts`: NativeAccelerator pattern (reuse from AgentDB, adapt for harness)
- `db.ts`: harness.db schema (7 Phase 1 tables, schemas per ADR-003/004)
- `pre-task.sh` / `post-task.sh`: Hook bridge scripts
- `degradation.ts`: Basic 5-level hierarchy (see ADR-007)

**Verification:** Start sidecar, fire hooks via curl, confirm responses, confirm harness.db writes.

### Phase 2: Learning Loop (ADR-3 scope)

Wire `POST /learn` to SONA trajectory recording, reward computation from research.db, and EWC consolidation. This closes the critical gap identified in the research: the learning path that was designed but never connected.

### Phase 3: Convergence (ADR-8 scope)

Align harness endpoints with ruflo's extension architecture. The sidecar becomes v3's integration layer rather than a parallel track (per M38).

---

## Consequences

### Positive

- **Eliminates 500–3000ms per-hook latency.** Native packages loaded once, HTTP calls <50ms target.
- **Closes the learning loop.** SONA receives trajectories from every post-task hook — the single most impactful fix.
- **Single integration point.** One package, one process, 10 endpoints (4 Phase 1, 6 Phase 2; swarm endpoints deferred per ADR-010). Replaces 7 routing systems (6 TS facades + 1 genuine native), 100+ MCP tools, and CLI dispatch.
- **Graceful degradation built in.** `Promise.allSettled` already handles partial native failures. Degradation hierarchy (ADR-007) extends this to runtime.
- **Research.db stays untouched.** Agent workflows continue unchanged. Sidecar reads but never writes.

### Negative

- **New process to manage.** Users must start/stop the sidecar (mitigated by auto-start from hook scripts and auto-sleep).
- **Port allocation.** HTTP on localhost requires a port; collisions possible (mitigated by PID file + configurable port).
- **NativeAccelerator coupling.** Sidecar depends on 8 @ruvector NAPI packages. If ruvector releases a breaking change, sidecar breaks (mitigated by pinned versions in package.json).

### Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| NAPI binary incompatibility across Node versions | Medium | Pin Node version in package.json engines; test in CI |
| Sidecar becomes a SPOF | Low | 5-level degradation hierarchy; Level 0 = sidecar dead, raw Claude Code (fail-open) |
| Memory leak over long sessions | Medium | 200MB ceiling with auto-restart if exceeded; idle sleep releases models |
| SQLite WAL contention between sidecar and research agents | Low | Two separate DB files; sidecar opens research.db read-only |

---

## Alternatives Considered

### 1. MCP-Only (No Sidecar)

Use claude-flow's existing MCP server as the integration point. Hooks would call MCP tools instead of HTTP endpoints.

**Rejected because:**
- MCP is designed for interactive tool use (IDE integration), not automatic control plane (hook-driven).
- MCP transport adds protocol overhead (JSON-RPC framing) for what are simple request/response calls.
- The existing MCP server has 100+ tools; the harness needs 6 endpoints.
- Per A1: "MCP is useful for manual inspection; hooks are the automatic path. Both should call into the same persistent sidecar."

### 2. In-Process Hook Handler (No Sidecar)

Load @ruvector packages directly inside `hook-handler.cjs`, eliminating the separate sidecar process.

**Rejected because:**
- Claude Code spawns a fresh process per hook invocation (verified in settings.json: `"command": "node ... hooks pre-task ..."` with `2>/dev/null || true`). Each invocation would re-load all native packages (500ms+).
- No way to persist HNSW index or SONA state across hook calls without an external process.
- Hook timeout is 2 seconds; NativeAccelerator initialization alone may exceed this on first call.

### 3. Per-Call npx (Status Quo)

Keep the current architecture where hooks call `npx claude-flow@alpha hooks <cmd>`.

**Rejected because:**
- 500–3000ms latency per call (measured).
- No state persistence between calls (SONA can't learn, HNSW can't accumulate).
- The learning loop remains broken — the fundamental problem this ADR solves.

### 4. Shared Library (dlopen/FFI)

Load @ruvector Rust crates directly as shared libraries via FFI, bypassing Node.js entirely.

**Rejected because:**
- NAPI bindings already exist and work (verified: 12 packages imported in NativeAccelerator via `Promise.allSettled`).
- FFI adds complexity without benefit — the existing NAPI bridge is the proven path.
- Loss of JS fallbacks that `Promise.allSettled` provides for graceful degradation.

### 5. Embedded in Claude Code (Plugin)

Ship the harness as a Claude Code plugin rather than a separate process.

**Rejected because:**
- Claude Code has no plugin API for persistent background processes.
- Hook system is the only extensibility point, and it's shell-based.
- Would require Claude Code changes (out of scope; we adapt to Claude Code, not the other way around).

---

## Verification

Per F19's 3-tier testing strategy:

1. **Offline replay.** Replay 148 existing research sessions against the sidecar. Verify that `/route` returns valid recommendations and `/learn` records trajectories correctly. Compare routing quality against baseline (current keyword-matching approach).

2. **Shadow mode.** Run sidecar alongside current hook infrastructure. Both fire; only current hooks affect Claude Code. Compare decisions, measure latency delta, confirm no regressions.

3. **A/B testing.** Enable sidecar for 50% of sessions. Measure research.db findings quality (severity distribution, session duration, files covered) between sidecar-routed and status-quo sessions.

---

## References

| Source | Location | Relevance |
|--------|----------|-----------|
| NativeAccelerator | `agentic-flow/packages/agentdb/src/backends/rvf/NativeAccelerator.ts` (489 LOC) | Composition root pattern; Promise.allSettled lazy loading |
| Hook shell scripts | `claude-flow/.claude/helpers/guidance-hook.sh` (13 LOC) | Current npx invocation pattern |
| Hook settings | `claude-flow/.claude/settings copy.json:109-173` | 7 hook commands configured with `2>/dev/null || true` |
| MCP daemon | `claude-flow/v3/@claude-flow/cli/src/commands/mcp.ts:84-89, 205` | Proven daemon + health endpoint pattern |
| SonaEngine | `ruvector/crates/sona/src/engine.rs:8` | Rust SONA engine struct |
| TrajectoryBuilder | `ruvector/crates/sona/src/trajectory.rs:123` | Trajectory construction |
| ArrayQueue | `ruvector/crates/sona/src/trajectory.rs:7,13` | Lock-free crossbeam queue for trajectories |
| hook-handler.cjs | `claude-flow/.claude/helpers/hook-handler.cjs` (229 LOC) | Current local-require dispatch (no npx) |
| Worker daemon | `claude-flow/v3/@claude-flow/cli/src/services/worker-daemon.ts` (941 LOC, 12 worker types) | Background worker pattern reference |
| Research questions | A1, A2, A3, E14, E15, E16 | Primary research inputs |
| DDD Bounded Context Map | `adr-drafts/DDD-bounded-context-map.md` | Sidecar Core context definition |
