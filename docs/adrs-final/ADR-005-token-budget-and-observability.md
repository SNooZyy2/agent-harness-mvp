# ADR-005: Token Budget & Observability

**Status:** Proposed
**Date:** 2026-03-08
**Deciders:** Engineering
**Related:** ADR-001 (Sidecar Architecture), ADR-002 (Hook Bridge), ADR-003 (Learning Loop), ADR-004 (Prompt Budget — D12)
**Derived from:** Questions H24, H25, H26

---

## Context

The harness injects context into every agent prompt: routing directives, symbol manifests, session state, and learning hints. Each injection costs tokens. If the harness adds 3,500 tokens of metadata to a prompt that already carries 9,500 tokens of CLAUDE.md instructions, the overhead may exceed the savings — the harness becomes a net cost rather than a net benefit.

Simultaneously, the harness needs to prove it's helping. Without observability, "is SONA actually learning?" and "are we saving tokens?" are unanswerable questions. The existing codebase has metrics infrastructure — some genuine, some fabricated — that we must evaluate honestly.

Finally, the persistent sidecar (per ADR-001) consumes memory continuously. Its operational cost must be bounded and predictable.

### Current State (Verified)

**1. Agent prompt overhead is 9,500+ tokens before a single line of code is read (H24).**

Measured directly from the research project's configuration:

| Component | Size (bytes) | Estimated Tokens |
|-----------|-------------|-----------------|
| Root `~/CLAUDE.md` | 8,939 | ~2,235 |
| Research `CLAUDE.md` | 20,688 | ~5,172 |
| Local `CLAUDE.md` | 2,041 | ~510 |
| Reader template (`agents/reader.md`) | 6,424 | ~1,606 |
| **Total per reader agent** | **~38K** | **~9,523** |

At ~$3/million input tokens (Sonnet), that's $0.0285 per agent in overhead alone. A 5-agent research swarm costs ~$0.14 in overhead before any agent reads a single file.

**2. Ruv's metrics system is a mix of genuine and fabricated implementations (H25).**

`hook_metrics` MCP tool (`agentic-flow/agentic-flow/src/mcp/fastmcp/tools/hooks/metrics.ts`, 172 LOC) contains **genuine** routing metrics:

```typescript
// metrics.ts:36-38 — real routing accuracy from history
const successCount = recentHistory.filter(h => h.success).length;
const routingAccuracy = recentHistory.length > 0
  ? successCount / recentHistory.length : 0;

// metrics.ts:95-103 — real learning velocity
let learningVelocity = 0;
const firstHalfRate = firstHalf.filter(h => h.success).length / firstHalf.length;
const secondHalfRate = secondHalf.filter(h => h.success).length / secondHalf.length;
learningVelocity = secondHalfRate - firstHalfRate;

// metrics.ts:160 — health determination
status: routingAccuracy > 0.7 ? 'healthy' : routingAccuracy > 0.5 ? 'learning' : 'needs-data'
```

But token savings metrics are fabricated:

```typescript
// token-optimizer.ts:176 — hardcoded savings, not measured
this.stats.totalTokensSaved += 50;  // "Agent Booster" saves

// token-optimizer.ts:227,235 — hardcoded cache savings
this.stats.totalTokensSaved += 100;  // per cache "hit"
```

The bench library (`agentic-flow/bench/lib/metrics.ts`, 216 LOC) is a genuine benchmarking framework for ReasoningBank (task success rate, token efficiency, learning velocity) — but it measures ReasoningBank in isolation, not the harness-as-a-whole.

**3. Ruv's daemon has no memory ceiling or idle detection (H26).**

The worker daemon (`worker-daemon.ts`, 941 LOC) and daemon command (`daemon.ts`, 693 LOC) implement genuine process lifecycle — PID files, SIGHUP survival, detached spawn, resource thresholds (`minFreeMemoryPercent: 20`). But:

- No auto-sleep: runs continuously regardless of activity
- No memory ceiling: monitors `process.memoryUsage()` but doesn't enforce limits
- No memory profiling by component: can't distinguish SONA state from HNSW index from EWC parameters
- No restart mechanism: if it crashes, it stays dead

**The cost of doing nothing:** The harness ships without a token budget, making it impossible to know if it helps or hurts. Metrics are a mix of real and fake with no way to tell which is which. The sidecar runs unbounded, accumulating state until it's killed.

---

## Decision

**Enforce a 1,000-token ceiling on all harness-injected context per agent. Emit 10 measured (never fabricated) metrics. Bound the sidecar at 200MB with auto-sleep after 30 minutes idle.**

Three interlocking decisions:

1. **Token budget (H24):** The harness adds ≤1,000 tokens per agent, offset by pruning ~2,000 tokens of CLAUDE.md sections it replaces. Net effect: prompt overhead decreases.

2. **Observability (H25):** 10 core metrics — 5 adopted from ruv's genuine `metrics.ts`, 5 new harness-specific. All measured from real data. Fabricated values return `null`.

3. **Resource budget (H26):** Sidecar targets ~80MB active, auto-sleeps to ~30MB after 30 minutes idle, hard ceiling at 200MB with LRU eviction. Reactive only — no background workers.

---

## Architecture

### Token Budget Allocation

The 1,000-token ceiling is allocated by function:

```
┌────────────────────────────────────────────────────┐
│           HARNESS INJECTION BUDGET                  │
│                1,000 tokens max                     │
│                                                     │
│  ┌─────────────┐  ┌─────────────┐  ┌────────────┐ │
│  │  Routing     │  │  Symbol     │  │  Session   │ │
│  │  Directive   │  │  Manifest   │  │  State     │ │
│  │  100 tokens  │  │  400 tokens │  │  100 tokens│ │
│  └─────────────┘  └─────────────┘  └────────────┘ │
│                                                     │
│  ┌─────────────┐  ┌──────────────────────────────┐ │
│  │  Learning    │  │  Reserve (error recovery,    │ │
│  │  Hint        │  │  future fields)              │ │
│  │  100 tokens  │  │  300 tokens                  │ │
│  └─────────────┘  └──────────────────────────────┘ │
└────────────────────────────────────────────────────┘
```

| Slot | Budget | Contents | Format |
|------|--------|----------|--------|
| Routing directive | 100 | Agent type + model tier + confidence | `[ROUTE] type=reader model=sonnet confidence=0.82` |
| Symbol manifest | 400 | Top-10 relevant symbols (path + name + type + signature) | `[SYM] path/file.ts:fn:functionName(args):RetType` |
| Session state | 100 | Session ID, files already read, current focus | `[SESSION] id=42 read=12 focus=auth-module` |
| Learning hint | 100 | Prior success pattern for similar tasks | `[LEARN] similar=reader@auth → 3 findings, quality=0.8` |
| Reserve | 300 | Absorbs overflow from any slot; unused reserve is not injected | — |

**Format rule (per B5):** All harness output uses dense `[TAG] key=value` format. No prose, no tables, no markdown in injected metadata. The sidecar formats; Claude parses.

### Progressive Disclosure by Agent Type

Not every agent needs every slot. Injecting routing metadata into an already-routed agent wastes tokens:

| Agent Type | Routing? | Symbols? | Session? | Learning? | Max Tokens |
|-----------|----------|----------|----------|-----------|------------|
| reader | No (already routed) | Yes (top-10 for target file) | Yes (what's read) | No | ~500 |
| mapper | No | Yes (cross-file symbols) | Yes (what's read) | No | ~500 |
| synthesizer | No | No (works from findings) | Yes (session findings) | No | ~100 |
| facade-detector | No | Yes (export signatures) | No | No | ~400 |
| router (pre-dispatch) | Yes | No | Yes (task context) | Yes | ~300 |

**Worst case:** A reader agent with all four slots filled: 100 + 400 + 100 + 100 = 700 tokens. Well under the 1,000 ceiling. The 300-token reserve absorbs edge cases (large symbol signatures, long file paths).

### CLAUDE.md Offset

The harness replaces existing CLAUDE.md sections that perform routing and orchestration manually. When the harness is active, these sections are pruned from agent prompts:

| Prunable Section | Estimated Tokens | Reason Prunable |
|-----------------|-----------------|-----------------|
| 3-Tier Model Routing table | ~300 | Harness selects models |
| Model Routing Authority | ~200 | Harness enforces this |
| Redundant routing directives | ~300 | Harness replaces manual routing instructions |
| **Total prunable (Phase 1-2)** | **~800** | |
| Swarm Activation Rules | ~500 | Deferred — harness doesn't yet handle swarm (ADR-010) |
| Trigger Phrases table | ~400 | Deferred — swarm-related, revisit at Phase 3+ |
| Research Swarm Compositions | ~600 | Deferred — swarm-related, revisit at Phase 3+ |
| **Total prunable (Phase 3+)** | **~1,500** | |

**Net token impact (Phases 1-2):** Harness adds ≤1,000 tokens, removes ~800 tokens of routing directives. Roughly break-even on token overhead, with better information density. Full ~2,300 token savings realized when swarm sections are pruned at Phase 3+ (per ADR-010).

### Break-Even Analysis

Beyond the CLAUDE.md offset, the harness prevents token waste:

| Waste Source | Estimated Cost | Harness Prevention | Savings/Agent |
|-------------|---------------|-------------------|---------------|
| Wrong agent type (mis-route) | 5,000–20,000 tokens (full prompt + irrelevant reads + wasted findings) | SONA routing prevents ~1 in 10 | 500–2,000 |
| Duplicate file reads | 2,000–8,000 tokens per dup | 50-entry "already read" list (200 tokens) | 200–800 |
| CLAUDE.md sections harness replaces | ~2,000 tokens per agent | Progressive CLAUDE.md pruning (per L36) | ~2,000 |
| **Total estimated savings** | | | **2,700–4,800/agent** |

At an overhead cost of 500–900 tokens, the harness achieves a **3x–9x return on token investment**. Even if savings estimates are halved, the harness still pays for itself.

---

## Observability

### Metrics Specification

10 core metrics in two tiers:

**Tier 1: Learning Metrics (adopted from ruv's genuine `metrics.ts`)**

| Metric | Computation | Source | Alert Threshold |
|--------|-------------|--------|-----------------|
| `routing.accuracy` | `successful / total` | Routing history | <0.5 after 20 dispatches |
| `routing.velocity` | `secondHalf.rate - firstHalf.rate` | Routing history | <0 after 50 dispatches |
| `routing.health` | `>0.7 healthy, >0.5 learning, else needs-data` | Derived | `needs-data` after 50+ dispatches |
| `agents.performance` | Per-agent success rate | Routing history | Any agent <0.3 after 10 runs |
| `patterns.learned` | Count of stored routing patterns | Pattern store | 0 after 20 dispatches |

These adopt ruv's algorithms directly (`metrics.ts:36-38`, `95-103`, `160`). The computation is genuine — only the fabricated token/cache metrics are discarded.

**Tier 2: Harness-Specific Metrics (new)**

| Metric | Computation | Source | Alert Threshold |
|--------|-------------|--------|-----------------|
| `overhead.tokens` | Actual token count at injection time | Prompt builder | >1,000 (hard ceiling) |
| `waste.misroutes` | Agent re-dispatched with different type | Post-task review | >20% of dispatches |
| `waste.duplicates` | File read when already read at ≥ depth | Session state | >10% of file reads |
| `efficiency.findings_per_agent` | `COUNT(findings) / COUNT(dispatches)` | research.db + harness.db | <1.0 |
| `efficiency.findings_per_1k_tokens` | `findings / (overhead_tokens / 1000)` | research.db + overhead | Declining trend over 5 sessions |

### Metrics Integrity Rule

**All metrics MUST be measured from real data.** If a metric cannot be computed from available state, the value is `null` — never a random number, never a hardcoded constant. This is a cultural departure from the existing codebase's `Math.random()` and `+= 200` patterns.

```typescript
// CORRECT — return null when data is insufficient
function routingAccuracy(history: RoutingDecision[]): number | null {
  if (history.length < 5) return null;  // Not enough data
  return history.filter(h => h.success).length / history.length;
}

// WRONG — fabricated fallback (this is what we're replacing)
function routingAccuracy(history: RoutingDecision[]): number {
  if (history.length === 0) return 0.85;  // "looks good"
  return history.filter(h => h.success).length / history.length;
}
```

### Metrics Storage

Metrics are stored in `harness.db` (per ADR-001's single-writer model):

```sql
CREATE TABLE harness_metrics (
  id INTEGER PRIMARY KEY,
  session_id INTEGER,
  metric_name TEXT NOT NULL,
  metric_value REAL,       -- NULL when insufficient data
  metadata TEXT,           -- JSON: {window_size, component, details}
  timestamp TEXT NOT NULL
);

CREATE INDEX idx_metrics_session ON harness_metrics(session_id);
CREATE INDEX idx_metrics_name ON harness_metrics(metric_name);
```

**Session summary:** At session end, compute and store aggregate metrics. This feeds SONA's trajectory evaluation (per C7: session-level reward signal from findings quality).

**No dashboard in MVP.** Metrics are queryable via SQL. A CLI command formats them:

```bash
harness metrics --session 42
# routing.accuracy:     0.78 (healthy)
# routing.velocity:    +0.12 (improving)
# overhead.tokens:      683  (within budget)
# waste.misroutes:      8%   (ok)
# findings_per_agent:   2.4  (good)
```

---

## Sidecar Resource Budget

### Memory Profile

| Component | Estimated Memory | Basis |
|-----------|-----------------|-------|
| Node.js baseline (idle) | 30–50 MB | Standard V8 heap |
| `@ruvector/sona` (SonaEngine) | 5–20 MB | 1000 trajectories ≈ 2MB; LoRA adapters ~5MB each |
| `@ruvector/router` (SemanticRouter) | 10–30 MB | ONNX embedding model (MiniLM-L6-v2) ~25MB; route table ~75KB |
| `@ruvector/ruvllm` (EwcManager) | 2–10 MB | Fisher information matrices; research-scale is small |
| `@ruvector/core` (VectorDb) | 5–50 MB | HNSW index; 1000 files ≈ 3MB, 10K vectors ≈ 30MB |
| SQLite connection + WAL | 1–5 MB | research.db ≈ 2.3MB on disk |
| **Total (active)** | **53–165 MB** | **~80 MB typical** |

For comparison: a single Claude Code session uses 200–400 MB. The sidecar at ~80MB is 20–40% of the host — significant but not prohibitive.

### Resource Targets

| Metric | Target | Ceiling | Enforcement |
|--------|--------|---------|-------------|
| Memory (active) | ~80 MB | 200 MB | LRU eviction at ceiling |
| Memory (sleeping) | ~30 MB | 50 MB | Release ONNX model, compact state |
| CPU (between calls) | ~0% | — | Event loop, no polling |
| CPU (per MCP call) | <100ms | 200ms | HNSW search + routing |
| Startup (cold) | 0.5–1.6s | 2s | NativeAccelerator `Promise.allSettled` |
| Wake from sleep | 0.2–0.7s | 1s | State deserialization |
| Disk (state files) | <10 MB | — | harness.db + snapshots |

### Auto-Sleep (30 Minutes Idle)

The sidecar tracks time-since-last-request. After 30 minutes with no calls:

```
1. Serialize SONA state to disk (~50-200ms)
2. Serialize HNSW index to hnsw_snapshot (~100-500ms)
3. Release @ruvector native memory (graceful NAPI shutdown)
4. Keep Node.js process alive (minimal footprint ~30MB)
5. On next request: lazy-reload via NativeAccelerator pattern
```

**Why 30 minutes:** A typical research session has bursts of 5–10 agents followed by review pauses. 30 minutes covers the longest reasonable inter-burst pause.

### Memory Ceiling Enforcement

When `process.memoryUsage().rss` exceeds 200MB:

1. Evict oldest SONA trajectories (keep most recent 500)
2. Compact HNSW index (remove vectors for files no longer in priority queue)
3. Log eviction to `harness_metrics` (metric: `resource.eviction_count`)
4. Never crash — degrade gracefully (per K33's 5-level hierarchy, ADR-007)

### What We Don't Adopt from Ruv's Daemon

The harness sidecar is **reactive** (responds to hook/HTTP calls), not **proactive** (runs workers on schedules). Ruv's worker daemon runs 7 scheduled tasks (map every 15min, audit every 10min, etc.). Combining reactive and proactive work in one process makes the sidecar unpredictably busy and violates the resource budget. Background workers, if needed later, should be a separate process.

---

## Implementation

### Token Budget Enforcement

```typescript
// In sidecar prompt builder
interface InjectionBudget {
  routing: number;    // 100 max
  symbols: number;    // 400 max
  session: number;    // 100 max
  learning: number;   // 100 max
  reserve: number;    // 300 max
}

const CEILING = 1000;

function buildInjection(agentType: string, context: TaskContext): string {
  const parts: string[] = [];
  let used = 0;

  // Progressive disclosure — only inject what this agent type needs
  if (needsRouting(agentType)) {
    const routing = formatRouting(context);  // [ROUTE] type=... model=... confidence=...
    used += countTokens(routing);
    if (used <= CEILING) parts.push(routing);
  }

  if (needsSymbols(agentType)) {
    const symbols = formatSymbols(context, 400);  // truncate to budget
    used += countTokens(symbols);
    if (used <= CEILING) parts.push(symbols);
  }

  if (needsSession(agentType)) {
    const session = formatSession(context);
    used += countTokens(session);
    if (used <= CEILING) parts.push(session);
  }

  if (needsLearning(agentType)) {
    const learning = formatLearning(context);
    used += countTokens(learning);
    if (used <= CEILING) parts.push(learning);
  }

  // Record actual overhead for metrics
  recordMetric('overhead.tokens', used);

  // Warn if approaching ceiling
  if (used > CEILING) {
    log.warn(`Injection overhead ${used} exceeds ceiling ${CEILING}`);
  }

  return parts.join('\n');
}
```

### Metrics Collection

```typescript
// Adopt ruv's genuine computation (metrics.ts:36-38, 95-103)
function computeLearningMetrics(history: RoutingDecision[]): LearningMetrics {
  if (history.length < 5) {
    return { accuracy: null, velocity: null, health: 'needs-data' };
  }

  const accuracy = history.filter(h => h.success).length / history.length;

  const mid = Math.floor(history.length / 2);
  const firstHalf = history.slice(0, mid);
  const secondHalf = history.slice(mid);
  const firstRate = firstHalf.filter(h => h.success).length / firstHalf.length;
  const secondRate = secondHalf.filter(h => h.success).length / secondHalf.length;
  const velocity = secondRate - firstRate;

  const health = accuracy > 0.7 ? 'healthy'
    : accuracy > 0.5 ? 'learning'
    : 'needs-data';

  return { accuracy, velocity, health };
}

// Harness-specific: findings efficiency (research.db for findings, harness.db for dispatches)
function computeEfficiency(sessionId: number): EfficiencyMetrics {
  const findings = researchDb.prepare(
    'SELECT COUNT(*) as count FROM findings WHERE session_id = ?'
  ).get(sessionId);

  // Agent count comes from harness.db routing history, not research.db
  // (research.db's file_reads has no agent_id column)
  const dispatches = harnessDb.prepare(
    'SELECT COUNT(*) as count FROM harness_metrics WHERE session_id = ? AND metric_name = ?'
  ).get(sessionId, 'routing.dispatch');

  if (!dispatches || dispatches.count === 0) {
    return { findingsPerAgent: null, findingsPer1kTokens: null };
  }

  const overhead = harnessDb.prepare(
    'SELECT SUM(metric_value) as total FROM harness_metrics WHERE session_id = ? AND metric_name = ?'
  ).get(sessionId, 'overhead.tokens');

  return {
    findingsPerAgent: findings.count / dispatches.count,
    findingsPer1kTokens: overhead?.total
      ? findings.count / (overhead.total / 1000)
      : null  // No overhead data → null, not fabricated
  };
}
```

### CLAUDE.md Pruning (per L36)

Phase-gated removal of harness-equivalent CLAUDE.md sections:

| Phase | Condition | Action |
|-------|-----------|--------|
| Phase 1 | Sidecar running, routing active | Remove "3-Tier Model Routing" table (~300 tokens) |
| Phase 2 | Routing accuracy >0.5 for 20+ dispatches | Remove "Model Routing Authority" + redundant directives (~500 tokens) |
| Phase 3+ | Swarm coordination active (ADR-009/ADR-010) | Remove "Swarm Activation Rules" + "Trigger Phrases" + "Research Swarm Compositions" (~1,500 tokens) |

**Each phase is gated on metrics — pruning doesn't happen until the harness proves it can replace the manual rules.** If routing accuracy drops below threshold, pruned sections are restored.

---

## Consequences

### Positive

- **Token budget is bounded and measurable.** The 1,000-token ceiling prevents prompt bloat. Every injection is counted and logged.
- **Net token savings from day one.** CLAUDE.md pruning removes ~2,000 tokens; harness adds ≤1,000. Net decrease even before routing improvements.
- **Honest metrics replace fabricated ones.** The system reports what it actually measures. Null values are explicit, not hidden behind hardcoded constants.
- **Sidecar cost is predictable.** ~80MB active, 200MB ceiling, auto-sleep at 30 minutes. No runaway state accumulation.
- **SONA learning is observable.** `routing.accuracy`, `routing.velocity`, and `routing.health` answer "is it actually learning?" directly.

### Negative

- **Token counting adds latency.** Each injection requires a token count computation (~1ms with tiktoken or byte-estimate heuristic). Acceptable given the 200ms per-request budget.
- **CLAUDE.md pruning requires coordination.** The harness must know which CLAUDE.md sections it replaces, which creates coupling between harness configuration and CLAUDE.md content.
- **200MB ceiling forces eviction.** Long-running sessions that accumulate many trajectories/vectors will hit the ceiling and lose older state. Mitigated by the 500-trajectory retention policy (most recent patterns are most relevant).

### Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| 1,000-token ceiling is too tight for complex symbol manifests | Medium | Reserve slot (300 tokens) absorbs overflow; adjust ceiling based on measured data |
| CLAUDE.md pruning removes sections the harness can't yet replace | Low | Phase-gated: sections only removed when metrics confirm harness competence |
| Metrics storage grows unbounded over many sessions | Low | Append-only with periodic aggregation; raw metrics older than 10 sessions can be compacted |
| Token counting heuristic diverges from actual model tokenization | Medium | Use byte-count / 4 heuristic initially; calibrate against tiktoken periodically |

---

## Alternatives Considered

### 1. No Token Budget (Inject Everything)

Inject all available metadata (routing, full symbol index, session history, learning context) without a ceiling.

**Rejected because:** Without a budget, harness overhead grows silently. Per H24, the harness's value proposition depends on costing less than the waste it prevents. Unbounded injection undermines this.

### 2. Dynamic Budget Based on Model Context Window

Scale the injection budget proportionally to the model's context window (e.g., 1% of context for Haiku, 0.5% for Opus).

**Rejected because:** Adds complexity without clear benefit. The harness operates at the sub-agent level where prompts are 10–20K tokens regardless of model. A fixed 1,000-token ceiling is simpler and sufficient. Revisit if the harness is used with very different prompt scales.

### 3. Fabricated Metrics with Calibration Later

Ship with approximate metrics (like ruv's `+= 50` token savings) and calibrate them against real measurements post-launch.

**Rejected because:** Fabricated metrics erode trust. The research explicitly identified this as a pattern across the codebase (`totalTokensSaved += 50`, `cacheHits = 2`, `Math.random()` for monitoring). The harness must break this pattern from day one. Null values are honest; fabricated values are not.

### 4. Sidecar Without Memory Ceiling

Let the sidecar grow without bounds, relying on the OS to handle memory pressure.

**Rejected because:** HNSW indices and SONA trajectories grow linearly with usage. A long research session (~100 agents, ~1000 file reads) could push the sidecar past 500MB — approaching or exceeding Claude Code's own footprint. The 200MB ceiling with LRU eviction keeps the sidecar as a lightweight companion, not a resource competitor.

### 5. Real-Time Dashboard (Ship with UI)

Build a metrics dashboard as part of MVP to visualize routing accuracy, token savings, and learning velocity.

**Rejected because:** Premature. The MVP needs to prove the harness works. SQL queries and a CLI formatter (`harness metrics --session N`) are sufficient for the team of 1–2 working on this. A dashboard is a post-MVP concern when there are multiple users and sessions to compare.

---

## Verification

Per F19's 3-tier testing strategy:

1. **Offline replay.** Replay 148 existing research sessions through the injection pipeline. Measure:
   - Does any session exceed the 1,000-token ceiling?
   - What is the distribution of injection sizes by agent type?
   - How many CLAUDE.md tokens are prunable per phase?

2. **Shadow mode.** Run metrics collection alongside current infrastructure. Compare:
   - Measured `routing.accuracy` vs manually assessed routing quality
   - `overhead.tokens` count vs actual model tokenization (validate heuristic)
   - `waste.duplicates` detection vs known duplicate file reads in research.db

3. **A/B testing.** Enable token-budgeted injection for 50% of sessions. Measure:
   - Findings quality (severity distribution) between budgeted and unbudgeted agents
   - Agent completion rate (do budgeted agents complete tasks at the same rate?)
   - Total session token cost (does the harness actually reduce total spend?)

---

## References

| Source | Location | Relevance |
|--------|----------|-----------|
| `hook_metrics` MCP tool | `agentic-flow/agentic-flow/src/mcp/fastmcp/tools/hooks/metrics.ts` (172 LOC) | Genuine routing accuracy, learning velocity, health algorithms |
| Token optimizer | `claude-flow/v3/@claude-flow/integration/src/token-optimizer.ts` | Fabricated savings patterns (`+= 50`, `+= 100`) to avoid |
| Bench metrics | `agentic-flow/bench/lib/metrics.ts` (216 LOC) | Genuine benchmark framework for ReasoningBank |
| Worker daemon | `claude-flow/v3/@claude-flow/cli/src/services/worker-daemon.ts` (941 LOC) | Resource thresholds, no auto-sleep (gap this ADR addresses) |
| Daemon command | `claude-flow/v3/@claude-flow/cli/src/commands/daemon.ts` (693 LOC) | PID file, SIGHUP handling, detached spawn |
| harness_metrics schema | ADR-001, `harness.db` | Metrics storage table definition |
| Structured prompt budget | ADR-004, D12 | Priority-ordered enrichment with drop semantics |
| CLAUDE.md pruning plan | L36 answer | Phase-gated slimming tied to metrics |
| Research questions | H24, H25, H26 | Primary research inputs |
| DDD Bounded Context Map | `adr-drafts/DDD-bounded-context-map.md` | Sidecar Core context (metrics as cross-cutting concern) |
