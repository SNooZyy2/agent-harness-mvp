# Bounded Context Map — Agent Harness Architecture

**Status:** Proposed
**Date:** 2026-03-08
**Derived from:** 38 research questions (A1–M38), verified against source repos
**Related ADRs:** ADR-001 through ADR-009

---

## Context Map Overview

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                          AGENT HARNESS PLATFORM                              │
│                                                                              │
│  External Systems (not owned)                                                │
│  ┌─────────────────┐              ┌─────────────────┐                        │
│  │   Claude Code   │              │   research.db   │                        │
│  │   (host)        │              │   (agent-owned)  │                        │
│  └────────┬────────┘              └────────┬────────┘                        │
│           │ hooks (shell)                  │ read-only                        │
│           │ PreToolUse / PostToolUse       │ (reward signals, files,          │
│           ▼                                │  findings, sessions)             │
│  ┌─────────────────┐                       │                                 │
│  │   HOOK BRIDGE   │ ◄── Anti-Corruption Layer                               │
│  │                 │                       │                                 │
│  │  pre-task.sh    │                       │                                 │
│  │  post-task.sh   │                       │                                 │
│  │  (~60 LOC)      │                       │                                 │
│  └────────┬────────┘                       │                                 │
│           │ HTTP localhost                  │                                 │
│           ▼                                │                                 │
│  ┌─────────────────────────────────────────┴────────────────────────────┐     │
│  │                        SIDECAR CORE                                  │     │
│  │                    (Orchestration Root)                               │     │
│  │                                                                      │     │
│  │  Lifecycle: start, health, sleep (30min idle), wake, shutdown        │     │
│  │  Degradation: 5-level hierarchy with per-component circuit breakers  │     │
│  │  State: harness.db (SQLite WAL, single-writer)                       │     │
│  │  Process: NativeAccelerator singleton (~489 LOC)                     │     │
│  │  Endpoints: Phase 1: /route, /learn, /health, /stats                │     │
│  │             Phase 2: +/guard, /record, /init, /shutdown, /query,    │     │
│  │                      /consolidate, /swarm/{init,route,complete,status}│    │
│  │                                                                      │     │
│  │  ┌──────────────────┬──────────────────┬──────────────────┐          │     │
│  │  │                  │                  │                  │          │     │
│  │  ▼                  ▼                  ▼                  │          │     │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐    │          │     │
│  │  │   LEARNING   │  │   ROUTING    │  │    INDEX     │    │          │     │
│  │  │   CONTEXT    │  │   CONTEXT    │  │   CONTEXT    │    │          │     │
│  │  │              │  │              │  │              │    │          │     │
│  │  │ @ruvector/   │  │ @ruvector/   │  │ @ruvector/   │    │          │     │
│  │  │   sona       │  │   router     │  │   core       │    │          │     │
│  │  │ @ruvector/   │  │ @ruvector/   │  │ @ruvector/   │    │          │     │
│  │  │   ruvllm     │  │   attention  │  │   graph-node │    │          │     │
│  │  │ @ruvector/   │  │              │  │              │    │          │     │
│  │  │   gnn        │  │              │  │              │    │          │     │
│  │  └──────────────┘  └──────────────┘  └──────────────┘    │          │     │
│  │                                                          │          │     │
│  └──────────────────────────────────────────────────────────┘          │     │
│                                                                        │     │
└────────────────────────────────────────────────────────────────────────┘     │
```

---

## 1. Hook Bridge Context

**Module:** `pre-task.sh`, `post-task.sh` (~60 LOC total)
**Role:** Anti-Corruption Layer
**Relationship to Claude Code:** Conformist (must accept Claude Code's hook contract exactly)
**Relationship to Sidecar Core:** Customer-Supplier (sidecar supplies endpoints, bridge consumes)

### Responsibility

Translates Claude Code's shell-based hook invocations into HTTP calls to the persistent sidecar. Absorbs all failure silently — if the sidecar is down, hooks return success and Claude Code proceeds unimpeded (per F20: "every component has a bypass").

### Invariants

- **Never blocks Claude Code.** All HTTP calls use `--max-time 2` with `|| true` fallback.
- **Never interprets responses.** Passes sidecar output to stdout for Claude to consume as system reminders; does not parse or transform.
- **Stateless.** No local files, no caching, no process state. The bridge is a pure relay.

### Key Operations

| Hook | Trigger | HTTP Call | Purpose |
|------|---------|-----------|---------|
| `PreToolUse[^Task$]` | Before Task tool | `POST /route` | Get routing recommendation |
| `PostToolUse[^Task$]` | After Task tool | `POST /learn` | Record trajectory + compute reward |

### Anti-Corruption Translation

```
Claude Code Hook Contract          →  Sidecar HTTP Contract
─────────────────────────────────     ──────────────────────
$TOOL_NAME (env var)               →  { "tool": "Task" }
$TOOL_INPUT (env var, JSON)        →  { "input": <parsed JSON> }
stdout (dense [TAG] key=value)     ←  { "suggestion": "...", "confidence": 0.85 }
exit 0 (always)                    ←  any HTTP status (ignored on error)
```

### What This Context Does NOT Do

- Does not select models (that's Routing)
- Does not learn from outcomes (that's Learning)
- Does not query symbols (that's Index)
- Does not manage sidecar lifecycle (that's Sidecar Core)

---

## 2. Sidecar Core Context

**Module:** `@agent-harness` main process (~900 LOC total package)
**Role:** Orchestration Root / Application Service
**Relationship to Hook Bridge:** Supplier (provides HTTP endpoints)
**Relationship to Learning/Routing/Index:** Published Language (defines the API each context implements)

### Responsibility

Owns the process lifecycle, HTTP server, database connections, degradation hierarchy, and the NativeAccelerator singleton that composes all @ruvector packages. This is the only context that touches `harness.db` for writes.

### Aggregates

#### ProcessLifecycle (Root Aggregate)

```
ProcessLifecycle
├── state: running | sleeping | degraded | stopped
├── port: number (from PID file or env)
├── idle_timer: 30min → auto-sleep (per H26)
├── wake(): sleeping → running (reload HNSW from harness.db)
├── sleep(): running → sleeping (flush HNSW snapshot to harness.db)
└── shutdown(): flush all state, release port
```

#### DegradationHierarchy (per K33)

```
DegradationHierarchy
├── Level 0: Full capability (all @ruvector loaded)
├── Level 1: Native fallback (JS polyfills for failed NAPI loads)
├── Level 2: Router-only (SONA disabled, static routing)
├── Level 3: Pass-through (no routing, no learning, hooks relay only)
├── Level 4: Offline (sidecar down, hooks return success immediately)
└── circuit_breakers: Map<component_name, CircuitBreaker>
    └── CircuitBreaker { threshold: 60%, window: 50, state: closed|open|half-open }
```

#### NativeAccelerator (Composition Root)

```
NativeAccelerator (~489 LOC, from intelligence-bridge.ts pattern)
├── lazy_load(): Promise.allSettled for 8 @ruvector packages
├── packages_loaded: Map<string, module | null>
├── fallback_mode: boolean (true if any native package failed)
├── route(prompt, context): SemanticRouter.query()
├── learn(trajectory): SonaEngine.record()
├── consolidate(): EwcManager.consolidate()
├── query(embedding): VectorDb.search()
└── stats(): aggregate from all components
```

### State Ownership

| State | Table in harness.db | Write Frequency |
|-------|---------------------|-----------------|
| Routing decisions | `routing_decisions` | Every pre-task hook |
| SONA trajectories | `sona_trajectories` | Every post-task hook |
| EWC Fisher matrices | `ewc_state` (BLOB) | On consolidation (~every 10 trajectories) |
| HNSW index snapshot | `hnsw_snapshot` (BLOB) | On sleep/shutdown |
| Harness metrics | `harness_metrics` | Every event |
| Symbol embeddings | `symbol_embeddings` (Phase 2) | On git-diff rebuild (session start) |

### Domain Events Published

| Event | Consumers | Trigger |
|-------|-----------|---------|
| `RoutingDecisionMade` | Learning (trajectory context) | /route completes |
| `TrajectoryRecorded` | Routing (HNSW update) | /learn completes |
| `ConsolidationCompleted` | Index (embedding refresh) | /consolidate completes |
| `DegradationLevelChanged` | Hook Bridge (adjust timeout) | Circuit breaker trips |
| `SidecarSleeping` | None (final flush) | 30min idle |

---

## 3. Learning Context

**Modules:** `@ruvector/sona`, `@ruvector/ruvllm` (EWC), `@ruvector/gnn`
**Role:** Core Domain (this is the value proposition)
**Relationship to Sidecar Core:** Published Language (implements /learn, /consolidate)
**Relationship to Routing:** Partner (mutual dependency — learning uses routing decisions as input; routing uses learned patterns as weights)
**Relationship to research.db:** Read-only Consumer (computes reward signals from findings quality)

### Responsibility

Records agent execution trajectories, computes continuous quality scores (not binary pass/fail per C7), consolidates patterns via EWC++ to prevent catastrophic forgetting, and feeds learned weights back to the Routing context.

### Aggregates

#### Trajectory (Root Aggregate)

```
Trajectory (per C7, G21, G23)
├── session_id: string
├── task_description: string
├── model_used: string (observed, not recommended — per D11)
├── model_recommended: string
├── start_time / end_time: timestamp
├── outcome: { files_changed, findings, errors }
├── quality_score: float 0.0–1.0 (continuous, per C7)
├── reward_signal: float (derived from research.db findings)
└── state: in_flight | completed | flushed
```

#### SonaEngine (Singleton Service)

```
SonaEngine (from @ruvector/sona)
├── trajectory_buffer: ArrayQueue (lock-free, per G21)
├── patterns: LearnedPattern[] (K-means++ clustered, order-independent)
├── record(trajectory): append to buffer
├── consolidate(): cluster buffer → patterns → EWC protect
├── query(context): return relevant patterns with confidence
└── cold_start(research_db): seed from existing sessions with 0.7x discount (per C10, L35)
```

#### EwcManager (Knowledge Protection)

```
EwcManager (from @ruvector/ruvllm)
├── fisher_matrices: Map<task_type, FisherInformation>
├── protect(new_patterns, old_patterns): EWC++ penalty
├── consolidate(): merge Fisher matrices across task types
└── importance(param): float (how critical this learned weight is)
```

### Invariants

- **Lock-free trajectory recording.** ArrayQueue ensures concurrent hook calls never block (per G21).
- **Order-independent learning.** K-means++ clustering means trajectory order doesn't affect learned patterns (per G21).
- **Atomic flush.** On shutdown, all in-flight trajectories flush to harness.db before process exits (per G23).
- **Quality-gated updates.** Circuit breaker prevents learning from corrupted data if accuracy drops below 60% over 50-window (per K34).

### Cross-Context Data Flow

```
research.db ──(read)──► Learning Context
                        │
                        │ reward_signal = f(findings.severity)
                        │ quality_score = continuous [0.0, 1.0]
                        │
                        ├──(learned_patterns)──► Routing Context
                        │                        (updates HNSW weights)
                        │
                        └──(fisher_matrices)──► harness.db
                                                (persisted for recovery)
```

---

## 4. Routing Context

**Modules:** `@ruvector/router` (SemanticRouter), `@ruvector/attention`
**Role:** Supporting Domain
**Relationship to Sidecar Core:** Published Language (implements /route, /query)
**Relationship to Learning:** Partner (consumes learned patterns; provides routing decisions as trajectory input)
**Relationship to Index:** Customer-Supplier (Index supplies symbol embeddings for context-aware routing)

### Responsibility

Given a task description and session context, recommend a model and agent configuration. Routing is **advisory** (per D11) — Claude Code may use a different model, and the Learning context records the divergence for future training.

### Aggregates

#### RoutingDecision (Value Object)

```
RoutingDecision (per D11)
├── recommended_model: string
├── confidence: float 0.0–1.0
├── reasoning: string (≤200 tokens, per H24)
├── observed_model: string | null (filled post-task)
├── diverged: boolean (recommended ≠ observed)
└── context: { task_type, files_in_scope, session_history_length }
```

#### SemanticRouter (Singleton Service)

```
SemanticRouter (from @ruvector/router)
├── embedding_model: ONNX (~25MB, loaded once per A2)
├── hnsw_index: VectorDb (from @ruvector/core)
├── learned_weights: float[] (from Learning context)
├── route(prompt, context): RoutingDecision
│   ├── embed(prompt) → vector
│   ├── hnsw_search(vector, k=5) → similar past decisions
│   ├── apply_learned_weights(candidates)
│   └── select(candidates) → recommendation
└── update_weights(patterns): incorporate new learned patterns
```

### Advisory Routing Protocol (per D11)

```
1. Hook fires PreToolUse[^Task$]
2. Bridge calls POST /route { task_description, context }
3. SemanticRouter returns { model: "opus", confidence: 0.82 }
4. Bridge writes [TASK_MODEL_RECOMMENDATION] model=opus to stdout
5. Claude Code may or may not use this recommendation
6. Hook fires PostToolUse[^Task$]
7. Bridge calls POST /learn { ..., observed_model: "sonnet" }
8. Learning records divergence: recommended=opus, observed=sonnet
9. Over time, routing adapts to what Claude Code actually accepts
```

### Structured Prompt Budget (per D12, H24)

```
PromptBudget
├── ceiling: 1,000 tokens total harness overhead
├── priority_order:
│   1. Model recommendation (≤50 tokens)
│   2. Task-type classification (≤30 tokens)
│   3. Relevant patterns from SONA (≤200 tokens)
│   4. Symbol context from Index (≤400 tokens)
│   5. Historical performance note (≤100 tokens)
├── drop_semantics: lowest-priority items dropped first when budget exceeded
└── offset: gains from CLAUDE.md pruning (~80 lines removed per L36)
```

---

## 5. Index Context

**Modules:** `@ruvector/core` (VectorDb), `@ruvector/graph-node` (dependency graph)
**Role:** Supporting Domain
**Relationship to Sidecar Core:** Published Language (implements /query for symbol lookup)
**Relationship to Routing:** Supplier (provides symbol embeddings for context-aware routing)
**Relationship to research.db:** Read-only Consumer (reads files/dependencies for cross-repo resolution)

### Responsibility

Maintains a symbol index of the 4 source repos (~99K symbols via tree-sitter), updated incrementally via git-diff on session start (per I27). Stores symbol embeddings in `harness.db`, cross-repo dependency metadata in `harness.db` (revised from E16 per I29).

### Aggregates

#### SymbolIndex (Root Aggregate)

```
SymbolIndex (per I27, I28, I29)
├── symbols: Map<qualified_name, SymbolEntry>
├── repo_boundary: ["claude-flow", "agentic-flow", "agentdb", "ruvector"]
├── update_strategy: git-diff incremental (session start only)
├── staleness_tolerance: one session (per I27)
├── rebuild(): full tree-sitter parse of 4 repos
├── incremental_update(git_diff): re-parse only changed files
└── query(name_or_embedding): SymbolEntry[]
```

#### SymbolEntry (Entity)

```
SymbolEntry
├── qualified_name: string (e.g., "ruvector::sona::SonaEngine")
├── repo: string (prefix for multi-tenancy per J30)
├── file_path: string
├── line_range: [start, end]
├── kind: function | class | type | const | module
├── imports: string[] (cross-boundary metadata per I28)
├── embedding: float[] (stored in harness.db)
└── last_updated: git_commit_hash
```

#### DependencyGraph (per I28, I29)

```
DependencyGraph (from @ruvector/graph-node)
├── nodes: SymbolEntry[]
├── edges: ImportRelation[]
│   └── ImportRelation { from: qualified_name, to: qualified_name, kind: direct | re-export }
├── cross_repo_deps(): edges where from.repo ≠ to.repo
└── dependents(symbol): all symbols that import this one
```

---

## 6. Swarm Context (DEFERRED — Phase 4, per ADR-010)

> **Deferral Notice:** This context is deferred until the single-agent harness (Phases 1-3) is proven and stable. Research data shows swarm-coordination has only 47% genuine coverage. The designs below remain valid as forward-looking architecture.

**Module:** Swarm coordination layer (~340 new LOC on ~14K adopted from v3)
**Role:** Supporting Domain (Phase 4 — deferred per ADR-010)
**Relationship to Sidecar Core:** Customer-Supplier (sidecar supplies `/swarm/*` endpoints, swarm consumes)
**Relationship to Learning:** Customer-Supplier (learning records swarm-level trajectories; swarm consumes per-agent routing)
**Relationship to Routing:** Customer-Supplier (routing provides per-agent model recommendations within swarm context)

### Responsibility

Coordinates multi-agent task execution with shared token budgets, agent type specifications, model escalation on failure, and swarm-level meta-strategy learning. Adopts v3's real swarm primitives (~14K LOC) rather than rebuilding.

### Aggregates

#### SwarmSession (Root Aggregate)

```
SwarmSession (per ADR-009)
├── swarm_id: string (UUID)
├── agents: AgentTypeSpec[] (formal type → model tier → token ceiling mapping)
├── token_budget: { total, consumed, auto_synthesis_threshold: 90% }
├── strategy: 'security' | 'coding' | 'research' | 'documentation'
├── status: initializing | running | synthesizing | completed | failed
├── partial_results: Map<agent_id, { result, status: complete | partial }>
└── escalation_chain: same-tier → tier-up → escalation-target → permanent fail
```

#### AgentTypeSpec (Value Object)

```
AgentTypeSpec
├── type: string (e.g., 'coder', 'reviewer', 'security-architect')
├── model_tier: 'haiku' | 'sonnet' | 'opus'
├── token_ceiling: number
├── tool_allowlist: string[]
├── escalation_target: string (agent type to escalate to on failure)
```

### Invariants

- **Swarm token budget is enforced.** Auto-synthesis triggers at 90% consumption to prevent runaway swarms.
- **Model escalation follows the chain.** same-tier → tier-up → escalation-target → permanent fail with partial results.
- **Partial results are always preserved.** Synthesis receives both complete and partial results with clear labeling.
- **Advisory coordination.** Consistent with ADR-004 — the orchestrating Claude makes final decisions.

### Domain Events Published

| Event | Consumers | Trigger |
|-------|-----------|---------|
| `SwarmInitialized` | Learning (trajectory context) | /swarm/init completes |
| `SwarmCompleted` | Learning (meta-strategy recording) | All agents done or budget exhausted |
| `AgentEscalated` | Routing (divergence signal) | Agent fails and escalates to higher tier |
| `AutoSynthesisTriggered` | Sidecar Core (metrics) | Token budget reaches 90% |

---

## Context Relationships Summary

```
┌──────────────┐
│  Claude Code  │
│  (External)   │
└──────┬───────┘
       │ hooks (Conformist)
       ▼
┌──────────────┐  HTTP (Customer-     ┌────────────────────────────────────┐
│  Hook Bridge  │──Supplier)──────────►│          Sidecar Core              │
│  (ACL)        │                      │       (Orchestration Root)         │
└──────────────┘                      └──┬──────────┬──────────┬───────────┘
                                         │          │          │
                              Published Language  Publ.Lang  Publ.Lang
                                         │          │          │
                               ┌─────────┴──┐  ┌───┴────┐  ┌──┴───────┐
                               ▼            ▼  ▼        │  ▼          │
                         ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐
                         │ Learning │◄►│ Routing  │◄─┤  Index   │  │  Swarm   │
                         │ Context  │  │ Context  │  │ Context  │  │ Context  │
                         │          │  │          │  │          │  │          │
                         │ (Core    │  │(Support) │  │(Support) │  │(Support) │
                         │  Domain) │  │          │  │          │  │ Phase 2) │
                         └────┬─────┘  └────┬─────┘  └────┬─────┘  └──┬──┬───┘
                              │             │              │           │  │
                              │             │◄─────────────────────────┘  │
                              │◄──────────────────────────────────────────┘
                              │ read-only   │              │ read-only
                              ▼             │              ▼
                         ┌─────────────────────────────────────┐
                         │           research.db               │
                         │          (External, agent-owned)    │
                         └─────────────────────────────────────┘

Relationship Types:
  Conformist:        Hook Bridge → Claude Code (must accept hook contract as-is)
  Customer-Supplier: Hook Bridge → Sidecar Core (sidecar defines endpoints)
  Published Language: Sidecar Core → Learning/Routing/Index/Swarm (shared API contract)
  Partner:           Learning ◄► Routing (mutual dependency on patterns/decisions)
  Customer-Supplier: Routing ← Index (routing consumes symbol embeddings)
  Customer-Supplier: Swarm → Routing (swarm consumes per-agent routing)
  Customer-Supplier: Swarm → Learning (learning records swarm-level trajectories)
  Read-only:         Learning/Index → research.db (never writes)
```

---

## Shared Kernel

The following types are shared across all internal contexts (Learning, Routing, Index) via the Sidecar Core's Published Language:

| Type | Definition | Used By |
|------|-----------|---------|
| `SessionId` | `string` (UUID) | All contexts — correlates trajectories, decisions, and symbol queries |
| `QualityScore` | `float [0.0, 1.0]` | Learning (output), Routing (input for weight updates) |
| `Embedding` | `float[]` (dimension from @ruvector/router ONNX model) | Routing (prompt embeddings), Index (symbol embeddings) |
| `Timestamp` | `number` (Unix ms) | All contexts — ordering, staleness checks |
| `ComponentHealth` | `{ name, state: healthy\|degraded\|failed, last_check }` | Sidecar Core (degradation), all contexts (circuit breakers) |

---

## Database Boundaries (per E16, I29, reconciled per cross-ADR review)

```
harness.db (sidecar-owned, single-writer)         research.db (agent-owned, read-only to sidecar)
──────────────────────────────────────────         ──────────────────────────────────────────────
sona_trajectories     (Learning, ADR-003)          files          (discovered source files)
sona_patterns         (Learning, ADR-003)          findings       (severity-tagged analysis)
routing_decisions     (Learning, ADR-003)          sessions       (focus, duration, outcome)
routing_divergences   (Routing, ADR-004)           domains        (topic classification)
ewc_state             (Learning, ADR-003, Ph2)     dependencies   (import graph)
hnsw_snapshot         (Routing Context)            exclusions     (ignored paths)
harness_metrics       (Sidecar Core)               symbols        (Index Context, per ADR-006)
metadata              (Sidecar Core, ADR-006)
symbol_embeddings     (Index Context, Ph2)
agent_type_specs      (Swarm Context, ADR-009 Ph4 — deferred per ADR-010)
swarm_budgets         (Swarm Context, ADR-009 Ph4 — deferred per ADR-010)
swarm_trajectories    (Swarm Context, ADR-009 Ph4 — deferred per ADR-010)
swarm_partial_results (Swarm Context, ADR-009 Ph4 — deferred per ADR-010)
```

> **Schema authority:** Learning-related tables (`sona_trajectories`, `sona_patterns`, `ewc_state`, `routing_decisions`) are authoritatively defined in ADR-003. ADR-001's original draft schemas are superseded. Symbol structural data stays in research.db per ADR-006 (revising E16).

---

## @ruvector Package → Context Mapping

| Package | Context | Role | Key Types |
|---------|---------|------|-----------|
| `@ruvector/sona` | Learning | Trajectory recording, pattern clustering, ReasoningBank | `SonaEngine`, `TrajectoryBuilder`, `LearnedPattern` |
| `@ruvector/ruvllm` | Learning | Catastrophic forgetting prevention via EWC++ | `EwcManager`, `FisherInformation` |
| `@ruvector/gnn` | Learning | Graph-aware pattern detection, replay buffer | `RuvectorLayer`, `ReplayBuffer`, `ElasticWeightConsolidation` |
| `@ruvector/router` | Routing | Semantic embedding + ONNX model routing | `SemanticRouter`, `RoutingDecision` |
| `@ruvector/attention` | Routing | Context window optimization, multi-head attention | `ScaledDotProductAttention`, sparse attention |
| `@ruvector/core` | Index + Routing | HNSW vector DB, quantization, SIMD search | `VectorDB`, `SearchQuery`, `DistanceMetric` |
| `@ruvector/graph-node` | Index | Dependency graph storage and traversal | Graph transaction engine |
| `@ruvector/tiny-dancer` | Sidecar Core | Lightweight model inference (optional) | Inference runtime |

---

## Ubiquitous Language

| Term | Definition | Context |
|------|-----------|---------|
| **Trajectory** | A complete record of one agent task execution: input, model used, output quality, duration | Learning |
| **Reward Signal** | A continuous [0.0, 1.0] score derived from research.db findings quality | Learning |
| **Advisory Routing** | A model recommendation that Claude Code may accept or ignore; divergence is recorded, not enforced | Routing |
| **Prompt Budget** | The 1,000-token ceiling for all harness-injected content per turn | Routing |
| **Circuit Breaker** | Per-component accuracy gate: opens at <60% over 50-window, disabling that component | Sidecar Core |
| **Degradation Level** | One of 5 tiers (L0 full → L4 offline) describing current harness capability | Sidecar Core |
| **Symbol** | A named code entity (function, class, type, const) extracted via tree-sitter from the 4 source repos | Index |
| **Cold Start** | First-run seeding of SONA from research.db sessions with 0.7x confidence discount | Learning |
| **Consolidation** | Periodic clustering of trajectory buffer into stable patterns, protected by EWC++ | Learning |
| **Bridge** | The thin shell scripts that relay hook invocations to the sidecar via HTTP | Hook Bridge |
| **Sidecar** | The persistent Node.js process holding all @ruvector packages in memory | Sidecar Core |
| **Divergence** | When the model Claude Code actually uses differs from the harness recommendation | Routing + Learning |
| **Swarm** | A coordinated group of agents with shared token budget, type specs, and meta-strategy learning | Swarm |
| **Agent Type Spec** | Formal definition of an agent type: model tier, token ceiling, tool allowlist, escalation target | Swarm |
| **Auto-Synthesis** | Automatic result aggregation triggered when swarm token consumption reaches 90% | Swarm |
