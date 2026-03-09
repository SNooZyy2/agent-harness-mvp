# ADR-009: Swarm Coordination & Agent Registry

**Status:** Deferred (per ADR-010 — single-agent-first pivot)
**Original Status:** Proposed
**Date:** 2026-03-09
**Deferred:** 2026-03-09
**Deciders:** Engineering
**Related:** ADR-001 (Sidecar Architecture), ADR-003 (Learning Loop), ADR-004 (Model Routing), ADR-005 (Token Budget), ADR-007 (Resilience), ADR-008 (Phasing)
**Derived from:** Forgotten Features Analysis (2026-03-09), cross-ADR review Q1-Q20

---

> **Deferral Notice (ADR-010):** This ADR is deferred until the single-agent harness (ADR-001 through ADR-008, Phase 1-2) is proven and stable. The research data shows swarm-coordination has only 47% genuine coverage vs 73-100% for single-agent domains. Building swarm on unproven foundations amplifies risk. All swarm work is Phase 3+ scope. The designs below remain valid as forward-looking architecture — they are not cancelled, only sequenced after single-agent maturity.

---

## Context

ADRs 001–008 design a harness that makes **individual agents** smarter: better routing (ADR-004), continuous learning (ADR-003), token budgets (ADR-005), and graceful degradation (ADR-007). Every ADR optimizes one agent's interaction with the sidecar. None addresses how N agents coordinate through it.

The word "swarm" appears across the 38 research questions 7 times — always as a given ("the research swarm spawns readers"), never as a design question. No question asks how task decomposition works, how agents pass results, what the swarm lifecycle is, or what happens when worker 3 of 5 fails.

This is the blind spot: ADRs 001–008 optimize per-agent performance while the orchestration layer — the thing that determines whether a complex multi-agent task succeeds — runs without harness awareness, without learned routing at the swarm level, and without token accounting.

### What Already Exists (Verified Against Source)

The v3 `@claude-flow/swarm/src/` package (~14K LOC) has real implementations for 5 of the 7 identified gaps. These were verified against source repos on 2026-03-09:

**1. Task Decomposition — REAL (hardcoded playbooks)**

`QueenCoordinator.decomposeTask()` at `queen-coordinator.ts:664-833`. Switch-based decomposition by task type (`coding` → design/implement/test, `testing` → analyze/execute, `research` → gather/analyze, `coordination` → plan/execute, plus generic fallback). Schema is well-defined: `SubTask` interface (lines 75-85) with `id`, `name`, `description`, `type`, `priority`, `dependencies[]`, `estimatedDurationMs`, `requiredCapabilities[]`, `recommendedDomain`.

**2. Agent-to-Agent Data Flow — REAL (message bus, not shared memory)**

`MessageBus` at `message-bus.ts` (607 LOC). Custom circular-buffer Deque with 4-level priority queue (urgent/high/normal/low), message TTL, deduplication, ack tracking with retry (configurable `retryAttempts`, default 3). Target: 1000+ msgs/sec. Workers receive `TaskDefinition` with inputs, produce `TaskResult`. Results stored in orchestrator state. No streaming intermediate outputs between workers.

**3. Swarm Lifecycle — REAL (comprehensive init/assign/monitor/teardown)**

`UnifiedSwarmCoordinator` at `unified-coordinator.ts` (1,844 LOC): constructor creates TopologyManager/MessageBus/ConsensusEngine (lines 163-182), `initialize()` starts heartbeat/health/metrics intervals, `assignTask()` routes to domain-appropriate agent via capability matching, `checkHeartbeats()` (line 956-973) detects missed heartbeats, `shutdown()` clears intervals and flushes state.

**4. Failure Handling — REAL (retry + reassign)**

`handleTaskFail()` at `unified-coordinator.ts:901-931`: if `task.retries < task.maxRetries`, increment retries, requeue, and reassign to a different agent. `checkHeartbeats()` detects dead agents, degrades health score, triggers `recoverAgent()` (line 975-989) which reassigns the dead agent's task. Consensus engines (Raft at `consensus/raft.ts`, 443 lines; Byzantine at `consensus/byzantine.ts`, 431 lines) are wired into the coordinator but never invoked for failure recovery.

**5. Agent Type Registry — REAL (41 registered types, 15-agent hierarchy)**

`AgentRegistry` at `coordination/agent-registry.ts` (544 LOC) with register/unregister/getState and capability-based querying via `getAgentsByCapability(taskType)`. `agent-tools.ts:33-55` lists 41 `ALLOWED_AGENT_TYPES`. `swarm.config.ts` defines the 15-agent hierarchy across 5 domains: Queen (1), Security (2-4), Core (5-9), Integration (10-12), Support (13-15).

**6. Consensus Engines — REAL (unused)**

Raft consensus at `consensus/raft.ts` (443 lines) and Byzantine fault tolerance at `consensus/byzantine.ts` (431 lines) are instantiated by `UnifiedSwarmCoordinator` (line 163-182) but never invoked for failure recovery or swarm-level decisions. The engines implement leader election and vote protocols but no call site triggers them.

### What's Missing

Two areas have **no implementation** and one has **partial implementation**:

**6. Swarm-Level Learning — PARTIAL**

`QueenCoordinator.recordOutcome()` (line 1840-1860) stores outcomes, calls `learnFromOutcome()` which creates a SONA trajectory per task, and `findMatchingPatterns()` (line 982+) finds similar past tasks. But this is per-task routing effectiveness only. No mechanism learns:
- "parallel extraction then sequential synthesis" outperforms "sequential everything"
- Optimal swarm size for different task complexities
- When to skip decomposition and assign to a single strong agent
- Which agent compositions have higher success rates

The `MatchedPattern` interface (lines 90-96) has `strategy` and `successRate` fields — the intent exists — but no code stores or retrieves swarm-level strategy patterns.

**7. Swarm-Level Token Budget — NOT IMPLEMENTED**

Agent concurrency is capped (15 max in `swarm.config.ts:70`, 10 max concurrent workers in `worker-dispatch.ts:59`). `AgentPool` has auto-scale thresholds (0.8 up, 0.2 down, 30s cooldown). But: no per-agent token limit, no swarm-level token cap, no token accounting at any level. Time budget exists (`swarm-decomposition.js:29` — `totalTime / 1.2` with equal allocation) but is not complexity-weighted.

**Additionally missing from the existing implementations:**

- **Auto-synthesis trigger.** No "quorum of results" logic. The lifecycle manages individual agents but doesn't model swarm-as-a-unit completing its mission. The queen (or orchestrating Claude) decides manually when to synthesize.
- **Per-type tool/model constraints.** The registry tracks agent instances, not agent type specifications. No formal "this agent type gets these tools, defaults to this model tier, handles these task types" constraint table.
- **Multi-swarm priority.** No priority ordering when multiple swarms compete for the 15-agent cap.
- **Model escalation on failure.** Retry requeues to any available agent; it doesn't try a more capable model tier.
- **Partial result preservation.** Failed tasks restart from scratch; intermediate outputs are discarded.
- **Direct agent-to-agent streaming.** Worker B can't subscribe to Worker A's output stream — only gets A's final result.
- **Consensus engines unused.** Raft and Byzantine engines (~874 LOC combined) are instantiated but never called. No swarm-level voting or leader election occurs during failure recovery or decomposition decisions.

### The Harness Integration Gap

The most critical missing piece: **none of the v3 swarm primitives know about the harness sidecar (ADR-001)**. The `UnifiedSwarmCoordinator` makes routing decisions internally (capability matching) that bypass the sidecar's learned router. SONA receives per-task trajectories but never swarm-level composition trajectories. Token budget (ADR-005) tracks per-hook overhead but has no concept of swarm-wide cost.

**The cost of doing nothing:** The harness optimizes individual agent routing to 80%+ accuracy (per K34's target) while the swarm coordinator above it makes decomposition and composition decisions with zero learning, zero token awareness, and zero harness feedback. Individual agents get smarter; the orchestra stays dumb.

---

## Decision

### Part 1: Adopt Existing V3 Swarm Primitives

**Do not rebuild what works.** The v3 swarm package has real implementations for decomposition, messaging, lifecycle, failure handling, and agent registration. This ADR adopts them as the swarm substrate and focuses on the five genuine gaps.

Adopted as-is (no modifications in Phase 1):

| Component | Source | LOC | Status |
|-----------|--------|-----|--------|
| Task decomposition | `queen-coordinator.ts:664-833` | ~170 | Hardcoded playbooks — sufficient for research and coding workflows |
| Message bus | `message-bus.ts` | 607 | Priority queue with TTL, dedup, ack tracking |
| Swarm lifecycle | `unified-coordinator.ts` | 1,844 | Init/assign/monitor/recover/teardown |
| Failure handling | `unified-coordinator.ts:901-989` | ~90 | Retry + reassign + heartbeat recovery |
| Agent registry | `agent-registry.ts` | 544 | Instance tracking with capability queries |
| Consensus engines | `consensus/raft.ts`, `consensus/byzantine.ts` | 874 | Instantiated but unused — **not adopted**. These remain dead code until a use case requires swarm-level voting (e.g., multi-queen arbitration). No Phase 2 work planned. |

### Part 2: Agent Type Specification Table

The existing registry tracks agent **instances** (runtime state) but not agent **type specifications** (static constraints). Add a type specification layer that the sidecar consults during routing.

```typescript
interface AgentTypeSpec {
  type: string;                    // e.g., 'coder', 'security-architect'
  defaultModelTier: 'haiku' | 'sonnet' | 'opus';
  allowedTools: string[];          // e.g., ['Read', 'Write', 'Edit', 'Bash']
  taskTypes: string[];             // e.g., ['coding', 'refactoring', 'debugging']
  maxConcurrent: number;           // per-type cap (e.g., only 1 queen)
  tokenBudget: {
    promptCeiling: number;         // max input tokens for this agent type
    outputCeiling: number;         // max output tokens
  };
  escalationTarget?: string;       // agent type to escalate to on failure
}
```

**Storage:** `agent_type_specs` table in `harness.db` (extends ADR-001 schema). Seeded from `swarm.config.ts` hierarchy on first run. Updated by SONA learning when observed outcomes justify tier changes.

```sql
CREATE TABLE agent_type_specs (
  id INTEGER PRIMARY KEY,
  agent_type TEXT UNIQUE NOT NULL,
  default_model_tier TEXT NOT NULL,     -- 'haiku' | 'sonnet' | 'opus'
  allowed_tools TEXT NOT NULL,          -- JSON array
  task_types TEXT NOT NULL,             -- JSON array
  max_concurrent INTEGER DEFAULT 5,
  prompt_ceiling INTEGER DEFAULT 8000,
  output_ceiling INTEGER DEFAULT 4000,
  escalation_target TEXT,               -- FK to agent_type
  last_updated TEXT NOT NULL
);
```

**Initial seed (from verified v3 hierarchy):**

| Agent Type | Default Tier | Task Types | Max Concurrent | Escalation Target |
|------------|-------------|------------|----------------|-------------------|
| `queen-coordinator` | opus | coordination, planning | 1 | — |
| `security-architect` | opus | security, threat-modeling | 2 | — |
| `security-auditor` | sonnet | security, auditing | 2 | security-architect |
| `coder` | sonnet | coding, refactoring, debugging | 5 | — |
| `reviewer` | sonnet | review, quality | 3 | — |
| `tester` | sonnet | testing, validation | 3 | — |
| `researcher` | sonnet | research, analysis | 3 | — |
| `planner` | sonnet | planning, decomposition | 2 | queen-coordinator |
| `memory-specialist` | sonnet | memory, indexing | 1 | — |
| `performance-engineer` | haiku | benchmarking, profiling | 2 | — |

### Part 3: Swarm-Level Token Budget

ADR-005 defines per-hook token overhead (1,000 token ceiling). This Part extends token accounting to the swarm level.

**Swarm token envelope:** Every swarm gets a total token budget computed at decomposition time.

```typescript
interface SwarmBudget {
  swarmId: string;
  totalInputTokens: number;       // sum across all agents
  totalOutputTokens: number;
  consumedInput: number;           // updated per post-task hook
  consumedOutput: number;
  perAgentCeilings: Map<string, { input: number; output: number }>;
  overheadAllocation: number;      // harness overhead (per ADR-005 ceiling × agent count)
}
```

**Budget computation:** At swarm init, the queen computes a budget based on task complexity and agent count:

```
swarm_budget = base_budget(task_type) × complexity_multiplier × agent_count
per_agent = swarm_budget / agent_count × weight(agent_type)
overhead = 1000 × agent_count  // per ADR-005 ceiling
```

Where `weight(agent_type)` is derived from `agent_type_specs.prompt_ceiling` — a researcher agent gets a larger share than a performance profiler.

**Enforcement:** The sidecar's `/route` endpoint (ADR-001) checks remaining budget before returning a routing recommendation. If `consumedInput > 0.9 × totalInputTokens`, the sidecar returns `{ action: "synthesize", reason: "budget_90pct" }` — a signal to the queen to stop spawning and begin synthesis.

**Tracking:** New `swarm_budgets` table in `harness.db`:

```sql
CREATE TABLE swarm_budgets (
  id INTEGER PRIMARY KEY,
  swarm_id TEXT UNIQUE NOT NULL,
  task_type TEXT NOT NULL,
  agent_count INTEGER NOT NULL,
  total_input_budget INTEGER NOT NULL,
  total_output_budget INTEGER NOT NULL,
  consumed_input INTEGER DEFAULT 0,
  consumed_output INTEGER DEFAULT 0,
  overhead_allocation INTEGER NOT NULL,
  status TEXT DEFAULT 'active',       -- 'active' | 'synthesizing' | 'complete' | 'over_budget' | 'aborted'
  created_at TEXT NOT NULL,
  completed_at TEXT
);
```

**Multi-swarm priority:** When two concurrent swarms compete for the 15-agent cap, priority is determined by:

1. **Explicit priority** (if set by user via `swarm init --priority high`)
2. **Task type** (security > coding > research > documentation)
3. **Progress** (swarm at 80% completion gets priority over swarm at 10%)
4. **First-come** (tiebreaker)

The sidecar tracks active swarm budgets and rejects `/route` requests that would exceed the global agent cap, returning `{ action: "queue", reason: "agent_cap", position: N }`.

### Part 4: Auto-Synthesis Trigger

The v3 lifecycle manages individual agents but has no "the swarm is done, synthesize" logic. Add a quorum-based completion trigger.

**Completion conditions** (any triggers synthesis):

| Condition | Trigger |
|-----------|---------|
| **All-complete** | All subtasks in status `completed` or `failed` |
| **Budget exhaustion** | `consumedInput > 0.9 × totalInputTokens` |
| **Quorum** | ≥ `ceil(N × 0.75)` subtasks complete (configurable threshold) |
| **Timeout** | Swarm elapsed time > `totalEstimatedDuration × 2.0` |
| **Critical failure** | ≥ `ceil(N × 0.5)` subtasks failed → triggers synthesis with partial results |
| **Catastrophic failure** | ≥ `ceil(N × 0.75)` subtasks failed → **aborts swarm** (no synthesis) |

**Abort vs. synthesis:** When the catastrophic failure threshold is reached, synthesis would produce garbage — the swarm lacks enough signal to synthesize from. In this case the swarm is aborted: status set to `'aborted'`, all in-flight agents cancelled, and the trajectory recorded with `qualityScore = 0.0` so SONA learns to avoid this composition. The sidecar returns `{ action: "abort", reason: "catastrophic_failure", failedCount: N }` to the orchestrating Claude, which can retry with a different strategy or escalate to the user.

**Synthesis protocol:**

```
1. Trigger fires → set swarm status to 'synthesizing'
2. Cancel any in-flight agents that haven't started work
3. Collect results from completed subtasks via message bus
4. Route synthesis task to queen (or dedicated synthesizer agent)
5. Synthesis agent receives: original task + all subtask results + failure summaries
6. On synthesis complete → set swarm status to 'complete'
7. Record swarm-level trajectory to SONA (Part 5)
```

**Implementation:** Add `SwarmCompletionMonitor` to `UnifiedSwarmCoordinator` — a 5-second polling loop that evaluates completion conditions against the swarm's task list. When a condition fires, it invokes the synthesis protocol.

### Part 5: Swarm-Level Meta-Strategy Learning

Per-task SONA learning (ADR-003) captures "task X succeeded with agent type Y at model tier Z." This Part captures swarm-level strategy patterns: "research tasks decomposed into 5 parallel readers + 1 sequential synthesizer produce better outcomes than 3 sequential readers."

**What a swarm trajectory records:**

```typescript
interface SwarmTrajectory {
  swarmId: string;
  taskType: string;
  decompositionStrategy: string;     // 'fixed_playbook' | 'dynamic'
  agentComposition: {                // what was spawned
    type: string;
    count: number;
    modelTier: string;
  }[];
  executionPattern: string;          // 'all_parallel' | 'phased' | 'sequential'
  completionTrigger: string;         // which condition fired
  subtaskOutcomes: {
    type: string;
    status: 'completed' | 'failed';
    durationMs: number;
    retryCount: number;
  }[];
  totalTokensConsumed: number;
  totalDurationMs: number;
  qualityScore: number;              // see Quality Score Computation below
  budgetEfficiency: number;          // qualityScore / totalTokensConsumed (normalized)
}
```

**Quality Score Computation:** The `qualityScore` is a 0.0–1.0 value derived from the same SONA scoring infrastructure used for per-task trajectories (ADR-003 C8). For swarm trajectories, the score is computed from three signals:

1. **Subtask completion ratio** (weight 0.4): `completed_subtasks / total_subtasks`. Partial results (Part 7) count as 0.3 of a completion.
2. **Synthesis acceptance** (weight 0.4): Whether the orchestrating Claude used the synthesis output without re-requesting. Measured via the post-task hook — if no follow-up task targets the same objective within 5 minutes, the synthesis is accepted (score 1.0). A re-request scores 0.0.
3. **Budget efficiency** (weight 0.2): `1.0 - (consumedTokens / allocatedBudget)`. A swarm that uses 60% of its budget scores 0.4; one that uses 100% scores 0.0.

The weighted sum produces the `qualityScore`. `budgetEfficiency` is then `qualityScore / (totalTokensConsumed / 10000)` (normalized per 10K tokens).

**Storage:** `swarm_trajectories` table in `harness.db`:

```sql
CREATE TABLE swarm_trajectories (
  id INTEGER PRIMARY KEY,
  swarm_id TEXT UNIQUE NOT NULL,
  task_type TEXT NOT NULL,
  decomposition_strategy TEXT NOT NULL,
  agent_composition TEXT NOT NULL,     -- JSON
  execution_pattern TEXT NOT NULL,
  completion_trigger TEXT NOT NULL,
  subtask_outcomes TEXT NOT NULL,      -- JSON
  total_tokens_consumed INTEGER,
  total_duration_ms INTEGER,
  quality_score REAL,
  budget_efficiency REAL,
  created_at TEXT NOT NULL
);
```

**Learning cycle:**

1. Swarm completes → record `SwarmTrajectory` to `swarm_trajectories` table
2. SONA receives the trajectory via `sona.endTrajectory()` with `qualityScore` as reward
3. Background loop (every 10 swarm completions or 30 minutes): extract strategy patterns via K-means++ clustering
4. Patterns stored in `sona_patterns` (ADR-003) with `pattern_type = 'swarm_strategy'`
5. On next swarm decomposition, `findMatchingPatterns()` queries for strategies that succeeded with similar task types

**What SONA learns at the swarm level:**

| Pattern | Example | Signal |
|---------|---------|--------|
| Optimal agent count | "research tasks: 5 readers outperform 3 by 40% quality" | quality_score vs. agent_count regression |
| Composition quality | "security audit: architect + auditor + tester > 3 auditors" | quality_score per composition hash |
| Execution order | "phased (read→map→synthesize) > all_parallel for research" | quality_score per execution_pattern |
| Budget efficiency | "3 sonnet agents > 1 opus agent for refactoring tasks" | budget_efficiency per tier distribution |
| Failure prediction | "swarms with >2 haiku agents on complex tasks fail 60%" | failure_rate per complexity × tier |

### Part 6: Harness-Swarm Integration

The sidecar (ADR-001) and swarm coordinator (v3) currently operate independently. This Part defines the integration points.

**New sidecar endpoints** (extend ADR-001's 6 endpoints):

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/swarm/init` | POST | Register a new swarm, allocate token budget, return swarm_id |
| `/swarm/route` | POST | Route a subtask within a swarm context (budget-aware) |
| `/swarm/complete` | POST | Record swarm completion, trigger meta-strategy learning |
| `/swarm/status` | GET | Return swarm budget status, agent allocation, completion progress |

**Integration flow:**

```
┌──────────────────┐     ┌──────────────────┐     ┌──────────────────┐
│  Claude Code     │     │  Sidecar          │     │  V3 Swarm        │
│  (orchestrator)  │     │  (ADR-001)        │     │  Coordinator     │
│                  │     │                    │     │  (adopted)       │
│  1. User request │     │                    │     │                  │
│     ───────────► │     │                    │     │                  │
│                  │     │                    │     │                  │
│  2. POST         │     │                    │     │                  │
│    /swarm/init   ├────►│ 3. Allocate budget │     │                  │
│                  │◄────┤    Return swarm_id │     │                  │
│                  │     │    + budget        │     │                  │
│                  │     │                    │     │                  │
│  4. Decompose    │     │                    │     │                  │
│    (queen or     │     │                    │     │                  │
│     playbook)    │     │                    │     │                  │
│                  │     │                    │     │                  │
│  5. Per subtask: │     │                    │     │                  │
│   POST           │     │                    │     │                  │
│   /swarm/route   ├────►│ 6. Check budget   │     │                  │
│                  │◄────┤    Return agent    │     │                  │
│                  │     │    type + tier     │     │                  │
│                  │     │    OR "synthesize" │     │                  │
│                  │     │                    │     │                  │
│  7. Spawn agent  │     │                    │     │                  │
│    (Task tool)   │     │                    │     │                  │
│                  │     │                    │     │                  │
│  8. post-task    │     │                    │     │                  │
│    hook fires    ├────►│ 9. Record outcome  │     │                  │
│                  │     │    Update budget   │     │                  │
│                  │     │    Check triggers  │     │                  │
│                  │◄────┤    (may return     │     │                  │
│                  │     │     "synthesize")  │     │                  │
│                  │     │                    │     │                  │
│  10. All done →  │     │                    │     │                  │
│   POST           │     │                    │     │                  │
│   /swarm/complete├────►│ 11. Record swarm   │     │                  │
│                  │     │     trajectory     │     │                  │
│                  │     │     SONA learning  │     │                  │
└──────────────────┘     └──────────────────┘     └──────────────────┘
```

**Key design choice:** The sidecar is **advisory**, not authoritative, for swarm coordination — consistent with ADR-004's "routing is advisory" principle (per D11). The orchestrating Claude makes final decomposition and composition decisions. The sidecar provides budget constraints, learned strategy recommendations, and agent type specifications. If Claude overrides, the divergence is recorded (per ADR-004's divergence tracking).

### Part 7: Model Escalation on Failure

The existing retry mechanism (Part 1) requeues failed tasks to any available agent at the same model tier. Add model-tier escalation:

```
Failure → retry 1: same agent type, same tier
        → retry 2: same agent type, one tier up (haiku→sonnet, sonnet→opus)
        → retry 3: escalation_target agent type (from agent_type_specs), one tier up
        → retry 4+: fail permanently, include partial context in synthesis
```

**Partial result preservation:** On task failure, capture whatever output was produced before the failure. Store in `swarm_partial_results` for inclusion in the synthesis prompt:

```sql
CREATE TABLE swarm_partial_results (
  id INTEGER PRIMARY KEY,
  swarm_id TEXT NOT NULL,
  subtask_id TEXT NOT NULL,
  partial_output TEXT,              -- whatever the agent produced before failing
  failure_reason TEXT,
  captured_at TEXT NOT NULL,
  FOREIGN KEY (swarm_id) REFERENCES swarm_budgets(swarm_id)
);
```

The synthesis agent receives both successful results and partial results, with clear labeling: `[COMPLETE] subtask-1 result...` vs `[PARTIAL — failed after retry 3] subtask-3 result...`.

---

## Architecture

### Extended harness.db Schema

ADR-001 defines 7 tables. This ADR adds 4:

**Note:** All schema DDL assumes `PRAGMA foreign_keys = ON` is set on connection open, consistent with ADR-001's harness.db connection setup.

```sql
-- Agent type specifications (Part 2)
CREATE TABLE agent_type_specs (
  id INTEGER PRIMARY KEY,
  agent_type TEXT UNIQUE NOT NULL,
  default_model_tier TEXT NOT NULL,
  allowed_tools TEXT NOT NULL,
  task_types TEXT NOT NULL,
  max_concurrent INTEGER DEFAULT 5,
  prompt_ceiling INTEGER DEFAULT 8000,
  output_ceiling INTEGER DEFAULT 4000,
  escalation_target TEXT,
  last_updated TEXT NOT NULL
);

-- Swarm-level token budgets (Part 3)
CREATE TABLE swarm_budgets (
  id INTEGER PRIMARY KEY,
  swarm_id TEXT UNIQUE NOT NULL,
  task_type TEXT NOT NULL,
  agent_count INTEGER NOT NULL,
  total_input_budget INTEGER NOT NULL,
  total_output_budget INTEGER NOT NULL,
  consumed_input INTEGER DEFAULT 0,
  consumed_output INTEGER DEFAULT 0,
  overhead_allocation INTEGER NOT NULL,
  status TEXT DEFAULT 'active',       -- 'active' | 'synthesizing' | 'complete' | 'over_budget' | 'aborted'
  priority TEXT DEFAULT 'normal',
  created_at TEXT NOT NULL,
  completed_at TEXT
);

-- Swarm-level learning trajectories (Part 5)
CREATE TABLE swarm_trajectories (
  id INTEGER PRIMARY KEY,
  swarm_id TEXT UNIQUE NOT NULL,
  task_type TEXT NOT NULL,
  decomposition_strategy TEXT NOT NULL,
  agent_composition TEXT NOT NULL,
  execution_pattern TEXT NOT NULL,
  completion_trigger TEXT NOT NULL,
  subtask_outcomes TEXT NOT NULL,
  total_tokens_consumed INTEGER,
  total_duration_ms INTEGER,
  quality_score REAL,
  budget_efficiency REAL,
  created_at TEXT NOT NULL
);

-- Partial results from failed subtasks (Part 7)
CREATE TABLE swarm_partial_results (
  id INTEGER PRIMARY KEY,
  swarm_id TEXT NOT NULL,
  subtask_id TEXT NOT NULL,
  partial_output TEXT,
  failure_reason TEXT,
  captured_at TEXT NOT NULL
);
```

### Sidecar Extension (~200 LOC)

```
@agent-harness/
├── src/
│   ├── sidecar.ts          # +4 endpoints (/swarm/init, /swarm/route, /swarm/complete, /swarm/status)
│   ├── swarm-budget.ts     # Budget allocation, consumption tracking, multi-swarm priority (~80 LOC)
│   ├── swarm-learning.ts   # Trajectory recording, strategy pattern extraction (~70 LOC)
│   └── completion.ts       # Auto-synthesis trigger evaluation (~50 LOC)
```

---

## Implementation Path

### Phase 4 Scope (after Phases 1–3 — per ADR-010)

> **ADR-010 revision:** This ADR was originally Phase 2. It is now Phase 4, blocked until the single-agent harness is proven across 50+ sessions (Phase 3 exit criteria). The implementation steps below remain valid but are renumbered to Phase 4.

This ADR is Phase 4 work. It depends on Phases 1–3 (stable single-agent harness with proven routing and learning). Within Phase 4, the 7 Parts are ordered by dependency:

| Step | Part | Deliverable | Est. LOC | Dependencies |
|------|------|-------------|----------|--------------|
| 2a | Part 1 | Verify v3 swarm primitives work with sidecar | 0 (test only) | ADR-001 Phase 1 |
| 2b | Part 2 | `agent_type_specs` table + seed data | ~40 | 2a |
| 2c | Part 3 | `swarm_budgets` table + `/swarm/init` endpoint | ~80 | 2b |
| 2d | Part 6 | `/swarm/route` + `/swarm/status` endpoints | ~60 | 2c |
| 2e | Part 4 | `SwarmCompletionMonitor` + auto-synthesis trigger | ~50 | 2d |
| 2f | Part 7 | Model escalation + `swarm_partial_results` | ~40 | 2d |
| 2g | Part 5 | `swarm_trajectories` + `/swarm/complete` + SONA integration | ~70 | 2e, 2f |

**Total Phase 2 estimate: ~340 LOC** (plus ~200 LOC of tests).

### Exit Criteria

Phase 2 is complete when:

1. A 5-agent research swarm runs with harness-allocated token budget
2. Budget exhaustion at 90% triggers auto-synthesis
3. Agent type specs influence routing decisions (sidecar returns type-appropriate model tier)
4. Swarm trajectory is recorded to `swarm_trajectories` on completion
5. After 10+ swarm completions, `findMatchingPatterns()` returns swarm-level strategy recommendations
6. Model escalation on failure produces measurably better retry success rate than same-tier retry

---

## Consequences

### Positive

- **Closes the orchestration blind spot.** The harness now optimizes both individual agent routing AND swarm-level composition.
- **Token visibility at swarm scale.** First time the system knows what a swarm costs and can enforce budgets.
- **Learning compounds.** Individual SONA learning (ADR-003) feeds into swarm strategy learning — a virtuous loop.
- **Minimal new code.** ~340 LOC on top of ~14K LOC of adopted v3 primitives. The ratio is right: adopt what works, build what's missing.
- **Auto-synthesis prevents runaway swarms.** Budget exhaustion and quorum triggers stop swarms that would otherwise consume tokens indefinitely.

### Negative

- **Advisory overhead.** The sidecar adds 4 HTTP calls per swarm (init + N routes + complete). At <50ms per call (ADR-001 target), a 5-agent swarm adds ~350ms total. Acceptable for multi-minute workflows.
- **V3 coupling.** Adopting v3 swarm primitives means inheriting their design constraints (no dynamic decomposition, no agent-to-agent streaming). These are accepted trade-offs, not bugs.
- **Learning cold-start at swarm level.** Per-task SONA can seed from 148 research sessions (ADR-003 C10). Swarm-level learning starts from zero — no historical swarm trajectory data exists. Minimum 10 swarm completions before strategy patterns emerge.

### Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| Budget estimates are wrong (too tight or too loose) | High | Start with 2x generous budgets; tighten based on observed consumption |
| Auto-synthesis fires too early (quorum threshold too low) | Medium | Default 75% quorum; make configurable per task type |
| V3 swarm primitives have undiscovered bugs | Medium | Phase 2a is a verification step before building on them |
| Swarm-level SONA patterns overfit to research workflows | Medium | Separate strategy patterns by `task_type`; no cross-type pattern matching until N>50 |
| Multi-swarm priority causes starvation | Low | First-come tiebreaker ensures no permanent starvation; monitor via `/swarm/status` |

---

## Alternatives Considered

### 1. Build Swarm Coordination from Scratch

Design new decomposition, messaging, lifecycle, and registry systems tailored to the harness.

**Rejected because:** V3 has ~14K LOC of real swarm code that works. Rebuilding duplicates effort and diverges from the convergence goal (ADR-008 M38). The genuine gaps (token budget, meta-learning, auto-synthesis) are ~340 LOC on top of the existing substrate.

### 2. Full Dynamic Decomposition (LLM-Driven Planning)

Replace hardcoded playbooks with LLM-driven task decomposition — the queen reasons about how to decompose each task.

**Deferred because:** The hardcoded playbooks cover research, coding, testing, and coordination workflows. Dynamic decomposition adds latency (LLM call for planning), cost (planning tokens), and unpredictability. Revisit when the `MatchedPattern` strategy learning (Part 5) has enough data to inform whether dynamic planning produces better compositions than playbooks.

### 3. Direct Agent-to-Agent Streaming

Enable Worker B to subscribe to Worker A's output stream for real-time pipelines.

**Deferred because:** The current message-bus model (B gets A's final result) is sufficient for batch workflows (research, coding, security audit). Streaming is needed for real-time pipelines (live monitoring, interactive debugging) which are not Phase 2 scope. The message bus architecture can be extended with streaming channels without breaking the batch model.

### 4. Swarm Coordinator as Separate Process

Run the swarm coordinator as its own process (separate from the sidecar).

**Rejected because:** Two persistent processes doubles operational complexity. The sidecar already holds the state needed for swarm decisions (SONA, router, token accounting). Adding 4 endpoints to the existing sidecar (~200 LOC) is simpler than managing a second process with its own lifecycle, health checks, and degradation hierarchy.

---

## Verification

### Offline Testing

Replay 10 historical research sessions (from the 148 in research.db) through the swarm coordination layer:
- Compute what swarm budgets would have been allocated
- Verify budget exhaustion trigger would have fired at appropriate points
- Verify agent type spec routing matches or improves upon actual routing used

### Shadow Mode

Run swarm coordination in shadow mode alongside current CLAUDE.md-driven swarm rules:
- Compare queen's decomposition decisions with harness's type spec recommendations
- Compare token consumption with vs. without budget enforcement
- Confirm auto-synthesis triggers fire within 10% of manual synthesis timing

### Live Validation

After 10 swarm completions:
- Verify swarm trajectories are recorded with non-null quality scores
- Verify `findMatchingPatterns()` returns strategies with >0.6 confidence
- Measure budget efficiency improvement over initial 10-swarm baseline

---

## References

| Source | Location | Relevance |
|--------|----------|-----------|
| QueenCoordinator | `claude-flow/v3/@claude-flow/swarm/src/queen-coordinator.ts` (2,025 LOC) | Decomposition, pattern matching, outcome recording |
| UnifiedSwarmCoordinator | `claude-flow/v3/@claude-flow/swarm/src/unified-coordinator.ts` (1,844 LOC) | Lifecycle, task assignment, failure handling, heartbeats |
| MessageBus | `claude-flow/v3/@claude-flow/swarm/src/message-bus.ts` (607 LOC) | Priority queue, TTL, dedup, ack tracking |
| AgentRegistry | `claude-flow/v3/@claude-flow/swarm/src/coordination/agent-registry.ts` (544 LOC) | Instance tracking, capability queries |
| Swarm config | `claude-flow/v3/swarm.config.ts` (455 LOC) | 15-agent hierarchy, 5 domains |
| ALLOWED_AGENT_TYPES | `claude-flow/v3/mcp/tools/agent-tools.ts:33-55` | 41 registered agent types |
| Consensus engines | `claude-flow/v3/@claude-flow/swarm/src/consensus/raft.ts` (443 LOC), `byzantine.ts` (431 LOC) | Instantiated but unused — not adopted in Phase 2 |
| Forgotten Features Analysis | `adr-reviews/forgotten-features.md` | Gap identification and ground-truth assessment |
| Cross-ADR Review | `adr-reviews/adr-combined-review.md` | Q1-Q20 consistency questions |
| Research questions | Implicit (no numbered questions — derived from cross-ADR analysis) | |
| ADR-001 | Sidecar architecture, harness.db schema, HTTP endpoints | Integration target |
| ADR-003 | SONA trajectory API, per-task learning, K-means++ extraction | Learning substrate |
| ADR-005 | Per-hook token ceiling (1,000 tokens), 10 core metrics | Budget baseline |
| ADR-007 | 5-level degradation, circuit breakers, session isolation | Resilience model |
| ADR-008 | Phase definitions, convergence with v3 | Phasing context |
