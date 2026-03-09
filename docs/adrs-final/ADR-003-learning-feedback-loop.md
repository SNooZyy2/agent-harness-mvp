# ADR-003: Learning & Feedback Loop

**Status:** Proposed
**Date:** 2026-03-08
**Deciders:** Engineering
**Related:** ADR-001 (Sidecar Architecture), ADR-002 (Hook Bridge), ADR-004 (Model Routing), ADR-007 (Resilience)
**Derived from:** Questions C7, C8, C9, C10, G21, G23

---

## Context

The harness's core value proposition is **continuous learning from agent outcomes**. Every time Claude dispatches a Task agent, the harness should learn: which routing decision led to which quality outcome, so future routing improves automatically.

**The learning loop is currently broken.** Four independent reward pathways exist in the V3 TypeScript codebase (SONA confidence, Q-learning, circuit breaker, EWC++), but none are wired to the deployed hooks. The shipped `hook-handler.cjs` calls `intelligence.feedback(true)` unconditionally — a no-op stub. SONA has processed zero trajectories across the entire system lifetime.

**Verified problems:**

1. **Binary reward, not quality.** The TS facade's `feedback(true/false)` discards all quality information. A task that found 5 critical vulnerabilities and a task that reformatted a comment both score `true` (per C7).

2. **Fake EWC gradients.** The consolidation pipeline feeds `Math.sin(i * 0.01) * stepCount` as gradients — synthetic data, not real model parameters. The Fisher matrix math is correct but operates on fabricated inputs (`hooks-tools.ts:1957-1977`).

3. **Character-level embeddings.** The SemanticRouter uses 384-dimensional character n-gram hash features, not semantic embeddings. This produces the observed 58% confidence for "architect" on file-reading tasks — character overlap, not intent matching (per C9).

4. **No persistence across calls.** Per-call process spawning means SONA state, HNSW index, and EWC matrices are discarded after every hook invocation. Learning requires state persistence — the fundamental dependency on ADR-001's persistent sidecar.

**What exists underneath:** The native `@ruvector/sona` crate has a production-quality trajectory API with per-step scalar rewards, lock-free concurrent recording, K-means++ pattern extraction, and EWC++ consolidation. The `NativeAccelerator` bridge in AgentDB (`SonaLearningBackend`) already wires the NAPI bindings. The algorithms are real — the wiring never connected them.

---

## Decision

**Wire the native `@ruvector/sona` trajectory API into the sidecar's `/learn` endpoint, replacing the broken TS feedback stub with continuous quality scoring and lock-free concurrent recording.**

The learning loop operates in two phases:

1. **Instant recording** (per-trajectory): When `post-task.sh` fires, the sidecar calls `sona.endTrajectory(trajId, quality)` with a computed quality score. The lock-free `ArrayQueue` accepts the trajectory in <0.1ms with no contention, even under concurrent agent load.

2. **Background learning** (periodic): SONA's background loop drains the trajectory buffer, runs K-means++ pattern extraction, applies EWC++ constraints to prevent catastrophic forgetting, and updates base LoRA weights. This runs on a configurable interval (harness default: every 10 trajectories or 5 minutes, whichever comes first — overriding native SONA's 1h default to ensure faster warm-up).

---

## Architecture

### Learning Data Flow

```
┌─────────────┐  task completes   ┌─────────────────────────────────────────────────┐
│ Claude Code  │  PostToolUse[Task] │              SIDECAR (ADR-001)                  │
│ (host)       ├──► post-task.sh ──►│                                                 │
└─────────────┘    (HTTP POST)     │  POST /learn                                    │
                                   │  ├── 1. Parse tool output + compute quality      │
                                   │  ├── 2. sona.endTrajectory(trajId, quality)      │
                                   │  │      └── ArrayQueue.push() [lock-free, <0.1ms]│
                                   │  ├── 3. Record to harness.db routing_decisions   │
                                   │  └── 4. Return dense [TAG] summary               │
                                   │                                                  │
                                   │  Background Loop (periodic)                      │
                                   │  ├── ArrayQueue.drain() → batch                  │
                                   │  ├── ReasoningBank.add_trajectories(batch)       │
                                   │  ├── ReasoningBank.extract_patterns() [K-means++]│
                                   │  ├── EWC++.constrain_gradients(patterns)         │
                                   │  ├── BaseLoRA.apply_update()                     │
                                   │  ├── Register pattern centroids as router intents│
                                   │  └── Persist to harness.db                       │
                                   └──────────────────────────────────────────────────┘
```

### Reward Signal Pipeline (per C7)

The native SONA API supports three levels of reward granularity:

```
Per-step reward:
  sona.addStep(trajId, activations, attentionWeights, stepReward)
  └── stepReward = partial quality signal (e.g., file relevance score)

Final quality:
  sona.endTrajectory(trajId, quality)
  └── quality = composite score computed from task outcomes

Periodic consolidation:
  sona.tick() → background pattern extraction
  sona.forceLearn() → immediate extraction (shutdown/manual)
  sona.flush() → persist via NativeAccelerator
```

**For the research harness**, the quality score computation:

```
quality = clamp(0.0, 1.0,
  findings_weight × min(1.0, findings_count / 3)
  + depth_weight × (lines_analyzed / total_lines)
  + severity_weight × has_high_severity_finding
)
```

Where `findings_weight=0.5`, `depth_weight=0.3`, `severity_weight=0.2`. These weights are initial values — SONA's own pattern learning adjusts routing based on which combinations produce the highest quality scores over time.

### Concurrency Model (per G21)

Five agents completing simultaneously is the expected case. The native SONA architecture handles this through three purpose-chosen concurrency primitives:

```
Agent 1 ─┐
Agent 2 ─┤                                ┌──────────────────────┐
Agent 3 ─┼── sona.endTrajectory() ──────► │  TrajectoryBuffer    │
Agent 4 ─┤   [each lock-free, <0.1ms]     │  ArrayQueue<10,000>  │
Agent 5 ─┘                                │  (crossbeam MPMC)    │
                                           └──────────┬───────────┘
                                                      │ drain() [batch]
                                           ┌──────────▼───────────┐
                                           │  BackgroundLoop      │
                                           │  K-means++ clustering│
                                           │  (order-independent) │
                                           └──────────┬───────────┘
                                                      │
                                           ┌──────────▼───────────┐
                                           │  EWC++ + BaseLoRA    │
                                           │  parking_lot::RwLock  │
                                           │  (read-many/write-one)│
                                           └──────────────────────┘
```

| Primitive | Location | Purpose |
|-----------|----------|---------|
| `crossbeam::ArrayQueue` | `trajectory.rs:7,11` | Lock-free MPMC trajectory buffer. No locks, no contention. Bounded (10,000), drops with counter on overflow. |
| `parking_lot::RwLock` | `coordinator.rs:13` | Protects ReasoningBank, EWC++, BaseLoRA. Multiple readers, exclusive writer. `try_write()` is non-blocking — gradient accumulation skips if locked (`instant.rs:103`). |
| `AtomicU64` | `trajectory.rs:226` | Trajectory ID generation. No duplicates under concurrent access. |

**Order doesn't matter.** K-means++ clustering is a set operation — it clusters vectors by spatial proximity, not arrival order. EWC++'s Fisher update uses EMA with decay=0.999; reordering 5 concurrent trajectories changes the Fisher diagonal by ~0.4% (per G21).

### Router Composition (per C9)

The three-router problem dissolves into a learner + index + safety composition:

```
Task description
      │
      ▼
┌─────────────────┐   embed via ONNX    ┌──────────────────┐
│ Query Embedding  │ ──────────────────► │ @ruvector/router  │
│ (384-dim Float32)│                     │ HNSW index        │
└─────────────────┘                     │ O(log n) lookup   │
                                        └────────┬─────────┘
                                                 │
                              score ≥ 0.7? ──────┤
                              ┌─────────┐        │
                         YES  │ Learned  │   NO   │
                              │ route    │        ▼
                              └─────────┘   ┌──────────────┐
                                            │ SONA pattern │
                                            │ confidence   │
                                            │ ≥ 0.6?       │
                                            └──────┬───────┘
                                              YES  │  NO
                                                   │   ▼
                                            ┌──────┘  ┌────────────┐
                                            │         │ Keyword    │
                                            │         │ heuristic  │
                                            │         │ → default  │
                                            │         │   'coder'  │
                                            │         └────────────┘
                                            ▼
                                    ┌──────────────┐
                                    │ Circuit      │
                                    │ breaker      │
                                    │ (5 failures  │
                                    │  → 90% pen.) │
                                    └──────────────┘
```

- **@ruvector/router** — stateless HNSW vector lookup with real Float32Array embeddings (replaces character-hash SemanticRouter)
- **@ruvector/sona** — learns from trajectories, produces pattern centroids that become router intents
- **Circuit breaker** — operational safety: 5+ consecutive model failures → 90% score reduction

The composition: SONA learns patterns → patterns produce centroids → centroids registered as router intents → router handles fast lookup. Learning feeds indexing.

---

## Cold Start Strategy (per C10)

First session has no trajectories. The bootstrap chain:

```
1. NativeAccelerator.initialize()                          [~50-100ms, parallel probes]
   └── Promise.allSettled loads @ruvector packages; sets JS fallback per failure

2. Seed SONA from research.db                              [~200ms]
   ├── Query completed sessions with quality outcomes
   ├── Compute embeddings via ONNX for task descriptions
   ├── Submit as synthetic trajectories with 0.7× confidence discount (per L35)
   └── sona.forceLearn() → extract initial pattern centroids

3. Seed router with intent embeddings                      [~50ms]
   ├── Pre-computed ONNX embeddings for 9 task categories
   ├── SONA pattern centroids → registered as router intents
   └── HNSW index builds incrementally (no batch rebuild needed)

4. Route with tiered confidence
   ├── Native router HNSW match (score ≥ 0.7) → learned route
   ├── SONA pattern match (confidence ≥ 0.6) → trajectory-based route
   ├── Keyword heuristic → fallback route
   └── Default: 'coder' (confidence 0.5)

5. After each task → sona.endTrajectory(quality) → warms in ~10-20 tasks
```

The 0.7× confidence discount on seeded trajectories ensures that real trajectory data (from actual routing + feedback) outweighs retroactive labels within ~10-15 tasks.

---

## Interruption Safety (per G23)

User hits Ctrl+C mid-swarm. Five agents running, two completed, three in-flight.

**No corruption is possible.** Trajectories are atomic — a trajectory enters the buffer complete (via `endTrajectory()`) or not at all. The `TrajectoryBuilder` lives in the caller's scope, not in the engine. `begin_trajectory()` only increments an atomic ID counter (`engine.rs:46-49`); no state is registered until `end_trajectory()` submits the completed trajectory.

| State Layer | On Interruption | Recovery |
|-------------|-----------------|----------|
| ArrayQueue buffer | Lost (volatile) | Acceptable — raw data, not knowledge |
| MicroLoRA gradients | Lost (volatile) | Negligible — rank-2 adapter, single session's contribution is tiny |
| ReasoningBank patterns | Lost if not persisted | Re-extractable from same data; periodic flush limits loss |
| EWC++ Fisher matrices | Lost if not persisted | Fresh restart = less forgetting-prevention, not wrong prevention |

**The gap:** Current daemon cleanup (`daemon.ts:68-77`) removes PID files but doesn't flush learning state.

**The fix:** Sidecar shutdown handler flushes before exit:

```
SIGINT/SIGTERM received:
  1. sona.forceLearn()     — extract patterns from buffered trajectories [~50ms]
  2. sona.flush()          — flush instant loop state [~10ms]
  3. persist(harness.db)   — write patterns + Fisher to SQLite [~40ms]
  4. cleanup PID file
  5. exit
```

**Periodic persistence** (every 5 minutes and after every background learning cycle) limits worst-case data loss to the last 5 minutes of trajectories.

**Recovery sequence:**

```
1. Sidecar starts (A2: persistent process, lazy init)
2. Load persisted patterns from harness.db
3. Check research.db for completed tasks from interrupted session
4. Re-submit synthetic trajectories for completed-but-unlearned tasks
5. Resume — no corruption, no poisoning
```

---

## Implementation

### `/learn` Endpoint (sidecar, `learner.ts`)

```typescript
// POST /learn — record trajectory outcome
async function handleLearn(req: Request): Promise<Response> {
  const { trajectoryId, toolOutput, taskDescription } = await req.json();

  // 1. Compute quality from task outcome
  const quality = computeQuality(toolOutput);

  // 2. Record in native SONA (lock-free, <0.1ms)
  sona.endTrajectory(trajectoryId, quality);

  // 3. Persist routing decision to harness.db
  db.prepare(`
    INSERT INTO routing_decisions (trajectory_id, quality, model, timestamp)
    VALUES (?, ?, ?, ?)
  `).run(trajectoryId, quality, toolOutput.model, Date.now());

  // 4. Check if background learning should trigger
  if (shouldRunBackgroundCycle()) {
    runBackgroundCycle();  // async, non-blocking
  }

  // 5. Return dense summary
  return new Response(
    `[LEARN] quality=${quality.toFixed(2)} patterns=${patternCount} buffer=${bufferSize}`
  );
}
```

### Quality Score Computation

```typescript
function computeQuality(output: TaskOutput): number {
  const findings = output.findings_count ?? 0;
  const linesAnalyzed = output.lines_analyzed ?? 0;
  const totalLines = output.total_lines ?? 1;
  const hasCritical = output.has_critical_finding ?? false;

  const findingsScore = Math.min(1.0, findings / 3);
  const depthScore = totalLines > 0 ? linesAnalyzed / totalLines : 0;
  const severityScore = hasCritical ? 1.0 : 0;

  return Math.min(1.0, Math.max(0.0,
    0.5 * findingsScore + 0.3 * depthScore + 0.2 * severityScore
  ));
}
```

### Background Learning Cycle

```typescript
function runBackgroundCycle(): void {
  // Runs in sidecar process, non-blocking
  const trajectories = sona.drain();       // drain ArrayQueue
  if (trajectories.length === 0) return;

  sona.tick();                              // K-means++ extraction + EWC++ update

  // Register new pattern centroids as router intents
  const patterns = sona.getPatterns();
  for (const pattern of patterns) {
    router.addIntent(pattern.id, pattern.centroid, {
      confidence: pattern.confidence,
      successCount: pattern.successCount,
    });
  }

  // Persist
  persistSonaState();
}
```

### Cold Start Seeding from research.db

```typescript
async function seedFromResearchDb(): Promise<void> {
  const sessions = researchDb.prepare(`
    SELECT s.id, s.started_at, COUNT(f.id) as finding_count,
           SUM(CASE WHEN f.severity IN ('high','critical') THEN 1 ELSE 0 END) as critical_count
    FROM sessions s
    LEFT JOIN findings f ON f.session_id = s.id
    GROUP BY s.id
    HAVING finding_count > 0
  `).all();

  for (const session of sessions) {
    const quality = Math.min(1.0, session.finding_count / 3) * 0.7;  // 0.7× discount
    const embedding = await computeEmbedding(session.description);
    const trajId = sona.beginTrajectory(embedding);
    sona.endTrajectory(trajId, quality);
  }

  sona.forceLearn();  // Extract initial patterns immediately
}
```

### harness.db Schema (learning-related tables)

```sql
-- Trajectory outcomes (append-only log)
CREATE TABLE IF NOT EXISTS sona_trajectories (
  id INTEGER PRIMARY KEY,
  trajectory_id INTEGER NOT NULL,
  quality REAL NOT NULL,
  model TEXT,
  task_description TEXT,
  timestamp INTEGER NOT NULL,
  session_id TEXT
);

-- SONA learned patterns (updated after each background cycle)
CREATE TABLE IF NOT EXISTS sona_patterns (
  id INTEGER PRIMARY KEY,
  pattern_id INTEGER NOT NULL UNIQUE,
  centroid BLOB NOT NULL,           -- Float32Array serialized
  confidence REAL NOT NULL,
  success_count INTEGER DEFAULT 0,
  last_updated INTEGER NOT NULL
);

-- EWC++ state (single row, updated on consolidation)
CREATE TABLE IF NOT EXISTS ewc_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  fisher_diagonal BLOB,             -- Float32Array serialized
  task_count INTEGER DEFAULT 0,
  last_consolidated INTEGER
);

-- Routing decisions (append-only, for auditing and replay)
CREATE TABLE IF NOT EXISTS routing_decisions (
  id INTEGER PRIMARY KEY,
  trajectory_id INTEGER,
  recommended_model TEXT,
  actual_model TEXT,
  quality REAL,
  confidence REAL,
  basis TEXT,                        -- 'embedding', 'pattern', 'heuristic', 'default'
  timestamp INTEGER NOT NULL
);
```

---

## Consequences

### Positive

- **Closes the learning loop.** SONA receives real trajectory data for the first time. The single most impactful fix across all 38 research questions.
- **Continuous quality, not binary.** `endTrajectory(quality)` accepts a scalar score that captures findings count, analysis depth, and severity — far richer than `feedback(true)`.
- **Zero contention under concurrency.** Lock-free `ArrayQueue` with 10,000 capacity handles 5+ concurrent agents without blocking. Order doesn't matter for K-means++ clustering.
- **Warm in ~10-20 tasks.** Research.db seeding provides initial patterns; real trajectories refine them quickly. The 0.7× discount ensures real data outweighs synthetic within a few sessions.
- **Interruption-safe by design.** No partial trajectories possible. Shutdown flush + periodic persistence limits worst-case loss to 5 minutes.

### Negative

- **Quality score is heuristic.** The `findings_count / 3 × depth_ratio` formula is a proxy for actual task quality. Misalignment between proxy and real quality could teach SONA wrong patterns. Mitigated: the accuracy-gated circuit breaker (ADR-007, K34) disables learning if quality drops below 60%.
- **ONNX dependency for embeddings.** Real semantic embeddings require an ONNX model (~50MB). Falls back to character-hash features if ONNX unavailable, but with reduced routing accuracy. Covered by ADR-001's degradation hierarchy.
- **Background learning competes with request handling.** K-means++ extraction is CPU-bound (~50ms for 50 trajectories). Mitigated: runs asynchronously on a separate tick, never blocks `/learn` responses.

### Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| Quality proxy diverges from real task quality | Medium | Accuracy-gated circuit breaker (K34): if routing accuracy drops below 60% over 50 decisions, disable SONA and fall back to heuristic routing |
| SONA learns stale patterns from research.db seeding | Low | 0.7× confidence discount; real trajectories overtake seeded patterns within ~15 tasks |
| ArrayQueue overflow under extreme concurrency | Very Low | 10,000 capacity vs ~50 trajectories/session; `dropped_count()` exposed via `/health` |
| Background cycle blocks request handling | Low | K-means++ runs async; `/learn` only pushes to lock-free queue |
| EWC++ over-constrains learning (too much forgetting prevention) | Medium | Fisher decay rate 0.999 (configurable); monitor via pattern count trend in `/stats` |

---

## Alternatives Considered

### 1. Binary Reward (Status Quo TS Pattern)

Keep `feedback(true/false)` and wire it to the deployed hooks.

**Rejected because:** Binary reward discards all quality differentiation. A task that finds 5 critical vulnerabilities scores the same as one that finds a minor style issue. The native SONA API already supports continuous quality — using binary would be a deliberate downgrade (per C7).

### 2. Deferred Scoring Only (Score at Session End)

Record all trajectories during the session, then batch-score at session end based on final research.db state.

**Rejected because:** Loses per-task granularity. A session with 30 tasks would assign one aggregate score to all of them. The two-phase model (record immediately, refine at session end) preserves per-task scoring while allowing batch re-evaluation (per C8).

### 3. Four Parallel Learning Systems (V3 Architecture)

Keep all four reward pathways (SONA confidence, Q-learning, circuit breaker, EWC++) as independent parallel systems.

**Rejected because:** Four systems learning from the same signal but independently creates inconsistency. The composition model (SONA + router + circuit breaker) has clear responsibilities: SONA learns patterns, router indexes them, circuit breaker prevents cascading failures. Q-learning is redundant when SONA uses K-means++ with vector centroids (per C9).

### 4. Real Model Gradients for EWC++

Replace synthetic `Math.sin()` gradients with actual model parameter gradients.

**Rejected because:** CLI-based harness has no access to Claude's model parameters. Native SONA's approach — recording activation traces and attention weights per trajectory step — provides gradient-like signals without requiring model internals. The EWC++ Fisher matrix operates on these proxy gradients, which is mathematically sound for preventing catastrophic forgetting of learned routing patterns (per C7).

### 5. Explicit User Feedback

Ask the user to rate task quality after each completion.

**Rejected because:** Adds friction to every task. Automatic quality scoring from measurable outcomes (findings count, analysis depth) is sufficient for routing optimization. User override can be added later as an enrichment, not a replacement (per F20: "every component has a bypass").

---

## Verification

### Tier 1: Offline Replay (per F19)

Replay 148 existing research sessions against the learning pipeline:
- Verify `endTrajectory()` records a trajectory for every completed task
- Verify quality scores distribute across [0, 1] (not clustered at 0 or 1)
- Verify K-means++ produces ≥3 distinct pattern clusters after 50 trajectories
- Verify seeded patterns from research.db have 0.7× discount applied

### Tier 2: Shadow Mode

Run learning pipeline in parallel with existing hooks:
- Compare routing decisions (embedding-based vs keyword-based) over 100 tasks
- Measure quality score correlation with research.db findings quality
- Verify lock-free recording adds <1ms to post-task hook latency
- Verify background cycle completes in <200ms

### Tier 3: A/B Testing

Split sessions 50/50 (harness-routed vs status quo):
- Primary metric: findings quality (severity × count) per session
- Secondary metric: routing confidence trend (should increase over sessions)
- Tertiary metric: divergence rate (recommended model ≠ actual model used)

### Acceptance Criteria

- SONA records ≥1 trajectory per completed task (not 0, as today)
- Quality scores are continuous (variance > 0.05 across a session)
- Pattern count increases monotonically over first 5 sessions
- No data corruption after simulated Ctrl+C at random points
- ArrayQueue overflow counter remains 0 under normal load (≤50 tasks/session)
- Cold start seeding completes in <500ms

---

## References

| Source | Location | Relevance |
|--------|----------|-----------|
| SonaEngine | `ruvector/crates/sona/src/engine.rs:8` | Native SONA engine entry point |
| begin_trajectory | `ruvector/crates/sona/src/engine.rs:46` | Trajectory builder creation |
| end_trajectory | `ruvector/crates/sona/src/engine.rs:52` | Trajectory submission to buffer |
| TrajectoryBuffer | `ruvector/crates/sona/src/trajectory.rs:11` | Lock-free ArrayQueue wrapper |
| ArrayQueue import | `ruvector/crates/sona/src/trajectory.rs:7` | crossbeam lock-free MPMC queue |
| LoopCoordinator | `ruvector/crates/sona/src/loops/coordinator.rs:13` | Manages instant + background loops |
| on_trajectory | `ruvector/crates/sona/src/loops/instant.rs:103` | Per-trajectory instant processing |
| run_cycle | `ruvector/crates/sona/src/loops/background.rs:108` | Background batch learning |
| extract_patterns | `ruvector/crates/sona/src/reasoning_bank.rs:150` | K-means++ pattern extraction |
| EwcPlusPlus | `ruvector/crates/sona/src/ewc.rs:66` | Elastic Weight Consolidation |
| update_fisher | `ruvector/crates/sona/src/ewc.rs:110` | Fisher information matrix update |
| QueryTrajectory | `ruvector/crates/sona/src/types.rs:114` | Trajectory data structure |
| SonaLearningBackend | `agentic-flow/packages/agentdb/src/backends/rvf/SonaLearningBackend.ts` | NAPI bridge for SONA persistence |
| NativeAccelerator | `agentic-flow/packages/agentdb/src/backends/rvf/NativeAccelerator.ts` (489 LOC) | Lazy-loads @ruvector packages |
| hook-handler.cjs | `claude-flow/.claude/helpers/hook-handler.cjs` (229 LOC) | Current broken feedback stub |
| TS SONA facade | `claude-flow/v3/@claude-flow/cli/src/memory/sona-optimizer.ts` | TS facade being replaced |
| Fake EWC gradients | `claude-flow/v3/@claude-flow/cli/src/mcp-tools/hooks-tools.ts:1957-1977` | Math.sin() synthetic gradients |
| Research questions | C7, C8, C9, C10, G21, G23 | Primary research inputs |
| DDD Bounded Context Map | `adr-drafts/DDD-bounded-context-map.md` | Learning Context definition |
