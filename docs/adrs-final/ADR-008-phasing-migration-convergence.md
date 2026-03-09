# ADR-008: Phasing, Migration & Convergence

**Status:** Proposed (Revised 2026-03-09 per ADR-010 single-agent-first pivot)
**Date:** 2026-03-08
**Deciders:** Engineering
**Related:** ADR-001 (Sidecar Architecture), ADR-002 (Hook Bridge), ADR-003 (Learning Loop), ADR-004 (Routing & Determinism), ADR-005 (Token Budget), ADR-006 (Symbol Index), ADR-007 (Resilience), ADR-010 (Single-Agent-First Pivot)
**Derived from:** Questions F17, F19, L35, L36, M37, M38, E15, G22

---

## Context

The harness initiative spans 7 ADRs, 4 source repos, and 38 research questions. The risk is familiar: building everything at once produces facades, not implementations. The existing codebase proves this — 33,843 lines of hook infrastructure across 3 repos, 7 competing routing systems, 3 independent circuit breaker implementations, and a learning loop that was designed in `post-task.ts` but never wired to actual SONA (per E15: "the single most damaging disconnect").

This ADR answers four questions the prior 7 ADRs leave open:

1. **What ships when?** ADRs 1-7 define *what* to build. This ADR defines the order, scope gates, and exit criteria for each phase.

2. **How do we validate?** The harness claims to improve routing quality. The 148 research sessions in the research DB provide ground truth for testing this claim before live deployment.

3. **What happens to existing data and configuration?** The research DB contains 13,066 findings across 148 sessions. CLAUDE.md files contain ~520 lines of routing logic that the harness subsumes. Neither can be discarded — both must be migrated.

4. **How does this converge with claude-flow v3?** V3 has 22 "Complete" ADRs and 21 workspace packages. The harness is a separate "compose real components" initiative. They must merge, not diverge.

### The Facade Problem (Quantified)

The research DB contains 918 FACADE findings across the broader system. Representative pattern from `NativeAccelerator.initialize()` (`NativeAccelerator.ts:60-70`):

```typescript
await Promise.allSettled([
  this.loadSimd(),              // @ruvector/ruvllm SimdOps
  this.loadWasmVerify(),        // @ruvector/rvf-wasm (NOT INSTALLED)
  this.loadWasmQuantization(),  // @ruvector/rvf-wasm (NOT INSTALLED)
  // ... 8 more components
]);
```

The pattern (parallel, fault-tolerant loading) is right; the scope (11 components in one pass) is wrong. Each attempt to ship everything at once — v3's 171 MCP tools, the 33K-line hook infrastructure, the 11-component NativeAccelerator — has produced the same result: code that exists but doesn't work.

### The Execution Primitive Question (M37)

Every prior ADR assumes Task tool as the agent substrate. Task tool has real constraints — no streaming, no inter-agent communication, no shared memory during execution, no cancel. But five alternatives evaluated in M37 (Headless Executor, TeammateTool, Agent Booster, Daemon subprocess, Container Pool) each carry their own problems:

| Model | Status | Blocker |
|-------|--------|---------|
| Task tool | Works | No streaming, no inter-agent messaging |
| Headless Executor | Code exists | ADR-019's API server/Docker/queue are spec-only |
| TeammateTool | Real but unreleased | Requires Claude Code >= 2.1.19, possibly feature-gated |
| Agent Booster | Partially real | Calls `npx` subprocess, not WASM as claimed; security risk |
| Container Pool | Buggy | `buildWorkerCommand()` ignores prompt and contextPatterns fields |

Task tool's constraints don't block the learning loop (which is the harness's core value). Its simplicity prevents the harness from becoming a distributed systems project.

### V3's Architecture vs. Implementation (M38)

V3's architecture is sound: DDD bounded contexts, plugin microkernel, MCP-first API, optional @ruvector with graceful fallbacks, TeammateTool bridge. V3's implementation is broken: 20 CRITICAL findings across v3 packages, including wrong SonaEngine constructor args, fabricated "150x-12,500x" speedup claims (multiplies latency by 1000), empty `saveToDisk()` stubs, a "HNSW index" using coin-flip p=0.5 instead of exponential level distribution, and an `AgentDBAdapter` that's a JS Map.

The harness and v3 solve the same problem from opposite directions — v3 top-down (grand architecture, plug components in), harness bottom-up (get components working, wrap minimally). They must converge.

## Decision

### Part 1: Four-Phase Rollout (F17)

Ship the harness in four phases, each with explicit scope, exit criteria, and estimated effort. Each phase proves a specific hypothesis before the next begins.

**Phase 1 (ADR-1): Minimum Viable Harness — ~600 lines**

Proves: *The learning loop works end-to-end.*

| Component | What It Does | Lines (est.) |
|-----------|-------------|-------------|
| Sidecar process | Persistent Node.js process, HTTP server, holds state in memory | ~150 |
| Router integration | Loads `@ruvector/router`, answers "which agent type for this task?" | ~100 |
| SONA integration | Loads `@ruvector/sona`, records trajectories, computes rewards | ~100 |
| Post-task hook | Shell script, fires on PostToolUse[Task], sends outcome to sidecar | ~30 |
| Pre-task hook | Shell script, fires on PreToolUse[Task], queries sidecar for routing | ~30 |
| Health endpoint | `/health` returns degradation level per ADR-007 K33 hierarchy | ~30 |
| Metrics store | SQLite table for ADR-005's 10 core metrics | ~80 |
| Fallback routing | Hardcoded route table for when router/SONA unavailable | ~80 |

**Exit criteria:** An agent completes → post-task hook fires → sidecar records trajectory in SONA → next pre-task hook queries SONA → routing recommendation changes based on accumulated learning. Verified via F19 Tier 1 replay testing at ≥ 60% routing accuracy.

**What Phase 1 explicitly excludes:**

| Component | Why Deferred | Phase Target |
|-----------|-------------|--------------|
| Symbol index | Separate hypothesis (code-aware routing), needs tree-sitter | Phase 2 |
| EWC memory protection | Only needed once SONA has enough trajectories to risk forgetting | Phase 2 |
| CLAUDE.md auto-pruning | Token optimization, not core learning | Phase 2 |
| Agent Booster WASM bypass | Optimization, not core loop | Phase 3 |
| `@ruvector/attention` MoE scoring | Refinement, not essential | Phase 3 |
| `@ruvector/graph-node` dependency graph | Enrichment, not core routing | Phase 3 |
| `@ruvector/gnn` tensor compression | Only matters at scale | Phase 4 |
| Multi-tenancy workflow separation | Phase 3 concern per J30 | Phase 3 |

**Phase 2: Code-Aware Routing — ~300 additional lines**

Proves: *Routing quality improves with code context (symbol index + EWC).*

- Symbol index: tree-sitter extraction, SQLite storage, git-diff staleness detection (ADR-006)
- EWC integration: `@ruvector/ruvllm` EwcManager protects learned routes from catastrophic forgetting
- CLAUDE.md section pruning: remove routing directives the harness replaces (~500 tokens, per L36 Phase 2). Swarm-related CLAUDE.md sections are NOT pruned at this phase (per ADR-010).
- Session-start hook: initialize sidecar if not running
- AIDefence consolidation: adopt `@claude-flow/aidefence` `ThreatDetectionService` (25 regex, 468 LOC) as canonical scanner; fix PII `lastIndex` bug; deprecate ruvbot's duplicate `AIDefenceGuard.ts` (28 regex, 763 LOC); strip dead types (`BehavioralAnalysisResult`, `PolicyVerificationResult` — zero implementation behind them); wire learning service to `harness.db` instead of `InMemoryVectorStore` (see `adr-reviews/forgotten-features-aidefence.md`)

**Exit criteria:** Routing accuracy on Tier 2 shadow testing ≥ 70% (10 points above Phase 1's 60% gate). EWC prevents accuracy regression when new task types are introduced. Single-agent harness is stable across 20+ sessions.

**Phase 3: Hardening & Optimization — ~400 additional lines**

Proves: *The single-agent harness is production-grade and delivers measurable ROI.*

> **ADR-010 change:** This phase was previously "Optimization & Multi-Tenancy" with swarm-related work. It is now focused on hardening the single-agent foundation before any swarm work begins.

- Agent Booster WASM bypass for trivial edits (fix current `npx` security risk)
- `@ruvector/attention` MoE scoring for multi-factor routing
- `@ruvector/graph-node` for dependency-graph-aware routing
- Workflow separation via embedding prefix (research vs coding routing tables, per J30)
- UserPromptSubmit hook for pre-routing
- Worker daemon for periodic SONA consolidation
- Performance benchmarking: measure actual token savings, routing accuracy, learning velocity across 50+ sessions

**Exit criteria:** Tier 3 A/B testing shows learned routing beats baseline by ≥ 10 percentage points over 50-decision window. Agent Booster uses real WASM. Single-agent harness has been running in production for 50+ sessions.

**Phase 4: Swarm Coordination (Deferred — per ADR-010)**

Proves: *Multi-agent coordination benefits from harness awareness.*

> **ADR-010 change:** All swarm work is deferred to Phase 4. This phase does NOT begin until Phase 3 exit criteria are met. See ADR-009 (Deferred) for the full swarm design. The rationale: swarm-coordination has only 47% genuine coverage in the research data, making it the highest-risk domain. Building swarm on an unproven single-agent foundation amplifies that risk.

- Adopt v3 swarm primitives (~14K LOC per ADR-009 Part 1) after verification
- Agent type specification table (ADR-009 Part 2)
- Swarm-level token budget (ADR-009 Part 3)
- Auto-synthesis trigger (ADR-009 Part 4)
- Swarm-level meta-strategy learning (ADR-009 Part 5)
- Harness-swarm integration endpoints: `/swarm/init`, `/swarm/route`, `/swarm/complete`, `/swarm/status` (ADR-009 Part 6)
- Model escalation on failure (ADR-009 Part 7)
- `@ruvector/gnn` tensor compression for memory management at swarm scale
- Federated learning across sessions
- CLAUDE.md swarm-section pruning (~1,500 tokens)

### Part 2: Execution Primitive Strategy (M37, E15, G22)

**Task tool is the execution primitive.** Per M37, its simplicity is a feature — the harness wraps it (per E15), not replaces it.

The harness abstracts the execution interface for future evolution:

```typescript
interface AgentExecutor {
  spawn(config: AgentConfig): Promise<AgentHandle>;
  onComplete(handle: AgentHandle, callback: (result: AgentResult) => void): void;
}
```

Default implementation: Task tool. The interface exists so TeammateTool can replace it when stable, without changing the routing or learning layers.

**E15: Task tool wrapping.** The pre-task hook enriches Task calls with routing metadata via system reminder injection. The post-task hook captures outcomes for SONA learning. This is the "single most damaging disconnect" fix — the learning loop that was designed but never wired.

**G22: Execution ordering is deferred.** SONA learns *task-to-agent mapping* (which agent type for this task), not *execution order* (which task runs first). Sequencing optimization is a Phase 4+ concern that depends on inter-agent communication primitives (TeammateTool) not yet stable.

### Part 3: Three-Phase ETL Pipeline (L35)

The 148 research sessions are a genuine training corpus. Extract trajectories and seed SONA at sidecar startup.

**Phase 1 — Extract (~100 lines of ETL script)**

Query the research DB for session trajectories with quality signals:

```typescript
// etl/extract-trajectories.ts — runs once, produces trajectories.json
for (const session of sessions) {
  const reads = db.prepare(`
    SELECT fr.file_id, f.relative_path, f.loc, fr.depth, fr.lines_read,
      COUNT(fi.id) as finding_count,
      SUM(CASE WHEN fi.severity = 'CRITICAL' THEN 4
               WHEN fi.severity = 'HIGH' THEN 3
               WHEN fi.severity = 'MEDIUM' THEN 2
               ELSE 1 END) as weighted_severity
    FROM file_reads fr
    JOIN files f ON fr.file_id = f.id
    LEFT JOIN findings fi ON fi.file_id = fr.file_id AND fi.session_id = fr.session_id
    WHERE fr.session_id = ?
    GROUP BY fr.file_id
  `).all(session.id);

  const quality = reads.reduce((sum, r) => sum + r.weighted_severity, 0)
    / Math.max(reads.length, 1) / 4.0;  // normalize to [0, 1]

  trajectories.push({
    taskDescription: session.focus,
    steps: reads.map(r => ({
      filePath: r.relative_path,
      fileSize: r.loc,
      depth: r.depth,
      findingCount: r.finding_count,
      weightedSeverity: r.weighted_severity
    })),
    quality: Math.min(quality, 1.0)
  });
}
```

**Phase 2 — Transform (embed + categorize)**

Retroactively label agent types based on finding patterns:

| Finding Pattern | Retroactive Agent Label |
|----------------|------------------------|
| `category = 'FACADE'` and `severity >= 'HIGH'` | `facade-detector` |
| `finding_count = 0` and `depth = 'SURFACE'` | `scanner` (correct triage) |
| `finding_count = 0` and `depth = 'DEEP'` | `scanner` (should have been triaged) |
| `severity = 'CRITICAL'` | `reader` (correct deep read) |
| `category IN ('INTEGRATION', 'ARCHITECTURE')` | `mapper` |
| All others | `reader` (default) |

Apply a **0.7× confidence discount** to all retroactive labels. These are inferred, not ground truth. Live trajectories get 1.0×. Per K34's accuracy-gated circuit breaker, if seeded routes degrade accuracy below 60%, the system disables them automatically.

**Phase 3 — Load (seed SONA + router at startup)**

```typescript
async function seedFromResearchDb() {
  const trajectories = JSON.parse(
    fs.readFileSync('trajectories.json', 'utf8')
  );
  for (const traj of trajectories) {
    const embedding = await onnx.embed(traj.taskDescription);
    const trajId = sona.beginTrajectory(embedding);
    for (const step of traj.steps) {
      sona.addStep(trajId, {
        context: step.filePath,
        action: step.retroactiveAgentType,
        quality: step.weightedSeverity / 4.0
      });
    }
    sona.endTrajectory(trajId, traj.quality * 0.7);  // Confidence discount
  }
  sona.forceLearn();
  const patterns = sona.findPatterns();
  for (const p of patterns) {
    router.addIntent(p.centroid, p.label, p.confidence);
  }
}
```

**What this gives us on day 1:** ~148 trajectories with real task descriptions and quality scores, router intents seeded from actual session outcomes, ~20-task warmup instead of ~50+ from cold start (per C10 estimates).

**What it does NOT give us:** agent-type ground truth (all historical reads used `reader`), token usage data, latency data, negative examples (what was correctly skipped). These gaps close as live sessions feed real trajectories.

### Part 4: Three-Tier Validation Strategy (F19)

**Tier 1 — Offline Replay (pre-launch, 148 sessions)**

Replay the 148 sessions through the harness routing logic without executing agents. For each session, route files to agent types via `@ruvector/router` and compare against the ground truth (actual findings produced, their severity, their category).

Evaluation questions:
- Files with CRITICAL findings → were they routed to `reader` (correct) or `scanner` (wrong)?
- Files with 0 findings → were they facade-detected (correct) or deep-read (wasted)?
- Files read at SURFACE that later needed DEEP → could the harness have predicted this?

**Success criterion:** ≥ 60% routing accuracy on replay data, matching K34's accuracy threshold. If the harness can't beat 60% on historical data, the router needs retraining before launch.

**Tier 2 — Shadow Mode (post-launch, 5+ sessions)**

Run the harness in shadow: hooks fire, sidecar records routing decisions, but routing output is NOT injected into Claude's context. Collect what the harness *would have* recommended vs what Claude *actually* chose vs what the outcome was.

**Success criterion:** After 5 shadow sessions, harness recommendations would have produced better outcomes ≥ 60% of the time. Then switch to active mode.

**Tier 3 — A/B Testing (steady-state)**

Per K34: 10% of routing decisions use baseline (hardcoded defaults), 90% use learned routing. Track accuracy for both populations. If learned routing falls below baseline + 10 percentage points, the circuit breaker trips. This is not a separate testing effort — it's the K34 circuit breaker running in production.

**What we do NOT need:**
- Full CI/CD test suite for the harness MVP (native components have their own: 65 KB Rust tests, 39 KB NativeAccelerator tests)
- Synthetic benchmarks (148 real sessions are more convincing)
- End-to-end integration tests that spawn real Claude Code agents (too slow, too expensive)

### Part 5: Phase-Gated CLAUDE.md Transition (L36)

CLAUDE.md currently does two jobs: (1) project configuration for Claude Code and (2) English-language routing directives that compensate for the absence of a programmatic routing layer. The harness eliminates job #2.

**Phase 1 (ADR-1 launch): Add harness presence marker, keep everything**

```markdown
## Agent Harness (Active)

A persistent sidecar at localhost:7420 handles model routing and learning.
- PreToolUse hook enriches Task calls with routing metadata
- PostToolUse hook reports outcomes for SONA learning
- If sidecar is unreachable, all hooks degrade gracefully (K33 Level 0)
```

All existing routing sections remain as documentation and K33 Level 0 fallback.

**Phase 2 (after Tier 2 shadow testing validates ≥ 70%): Slim routing sections**

Replace model routing tables, routing authority declarations, and redundant routing directives (~500 tokens) with:

```markdown
## Routing

The agent harness handles model selection and swarm decisions.
Do not override routing directives unless accuracy drops below 60% (K34 circuit breaker).
For manual routing: `curl localhost:7420/route -d '{"task": "description"}'`
```

Keep behavioral rules, file org, architecture, build/test, security, concurrency — untouched.

**Phase 3 (after 50+ live sessions, single-agent stable): Slim agent catalog**

Remove the 60+ agent type catalog. The harness selects agent types automatically. Claude only needs agent categories for human-readable status messages, not the full menu. Swarm activation rules, trigger phrases, and research swarm compositions (~1,500 tokens) are pruned only when Phase 4 swarm coordination is active (per ADR-010).

**What stays permanently (~210 lines, down from ~520):**

| Category | ~Lines | Reason |
|----------|--------|--------|
| Behavioral rules | 10 | Safety constraints |
| File organization | 15 | Project structure conventions |
| Architecture preferences | 15 | DDD, TDD, event sourcing — developer style |
| Build & test commands | 15 | Project-specific toolchain |
| Security rules | 10 | Defense-in-depth |
| Concurrency rules | 10 | Claude Code behavioral constraint |
| Harness presence marker | 5 | Tells Claude the sidecar exists |
| Session protocol (research) | 50 | User-facing workflow |
| DB query recipes (research) | 80 | Agent prompt templates |

### Part 6: V3 Convergence Plan (M38)

The harness is NOT a separate project. It is the ~900 lines (per A3) that correctly compose NativeAccelerator + @ruvector packages into a persistent sidecar. This is what `@claude-flow/integration` was supposed to be.

**Principle: Adopt v3's architecture, replace v3's @ruvector integrations.**

| V3 Component | Action | Rationale |
|-------------|--------|-----------|
| DDD structure (ADR-002) | **Keep** | Good boundaries, clean layers |
| Plugin architecture (ADR-004) | **Keep** | Harness can be a plugin |
| MCP-first API (ADR-005) | **Keep** | Sidecar exposes MCP tools |
| Unified Memory (ADR-006) | **Replace impl** | AgentDBAdapter is a JS Map — use real @ruvector/core |
| Agent Booster (ADR-026) | **Fix impl** | Good idea, but use real WASM not `npx` |
| TeammateTool (ADR-027) | **Keep** | Correct forward-looking design |
| `@claude-flow/integration` | **Replace** | Current delegation is aspirational |
| `ruvector-provider.ts` | **Replace** | Calls non-existent HTTP endpoints |
| `intelligence.ts` LocalSonaCoordinator | **Replace** | Circular buffer, not real SONA |
| HNSW index | **Replace** | v3's JS HNSW uses coin-flip level distribution |

**Who wins on conflicting decisions:**

| Decision | V3 Says | Harness Says | Winner |
|----------|---------|-------------|--------|
| Execution primitive | Task + 5 alternatives | Task primary | **Harness** — simplicity (M37) |
| Routing | 3-tier Agent Booster | Single `@ruvector/router` | **Harness** — one real router, not 7 facades (A1) |
| Hook bridge | `npx` per-call | Persistent sidecar via HTTP | **Harness** — eliminates 90% latency (A2) |
| Memory backend | In-memory JS Map | SQLite + @ruvector/core HNSW | **Harness** — persistence + real HNSW |
| SonaEngine constructor | 4 positional args (wrong) | 1-arg constructor per NAPI binding | **Harness** — read the Rust source |
| Performance claims | "150x-12,500x" (fabricated) | Measure, don't fabricate | **Harness** — honest metrics |
| Package count | 21 workspace packages | 1 package (~900 LOC) | **Harness** — minimal surface |

**Merger timeline:**

| Phase | Action | Outcome |
|-------|--------|---------|
| Phase 1 (now) | Build harness as standalone package | Working sidecar with real @ruvector integration |
| Phase 2 | Publish as `@claude-flow/harness` (or replace `@claude-flow/integration`) | Drops into v3's package structure |
| Phase 3 | Fix v3's broken integrations using harness as reference | v3 memory, intelligence, providers all work |
| Phase 4 | Harness functionality absorbed into v3 packages | Harness ceases to exist as separate entity |

**What survives from each:**

From v3: DDD structure, plugin system, MCP tool surface (reduced from 171 to ~20 useful tools), TeammateTool bridge, Headless Executor for daemon workers, CLI commands, hook system.

From harness: Correct NativeAccelerator composition, working @ruvector/sona integration, real @ruvector/router routing, persistent sidecar architecture, honest metrics, symbol index integration, post-task learning loop (the E15 fix).

From neither (new): Proper SonaEngine initialization (1-arg constructor per NAPI binding), correct HNSW level distribution (exponential, not coin-flip), real persistence (not empty `saveToDisk()` stubs), real benchmark numbers replacing fabricated speedup claims.

## Architecture

### Phase Dependencies

```
Phase 1 ──────────────► Phase 2 ──────────► Phase 3 ──────────► Phase 4
(Learning loop)          (Code context)       (Hardening)          (Swarm — deferred)
   │                          │                    │                    │
   │                          │                    │              ADR-009 scope
   │                          │                    │              (47% genuine coverage
   │                          │                    │               — highest risk domain)
   │                          │                    │
  Tier 1 replay          Tier 2 shadow        Tier 3 A/B         Swarm validation
  (≥60% accuracy)        (5 sessions)         (50+ sessions)     (after single-agent stable)
                              │                    │
                         CLAUDE.md routing    CLAUDE.md swarm
                         sections cut         sections cut
                         (~500 tokens)        (~1,500 tokens)
```

### Component-to-Phase Mapping

```
┌─────────────────────────────────────────────────────────────────┐
│                    PHASE 1 (~600 LOC)                           │
│                                                                 │
│  ┌──────────┐   ┌──────────┐   ┌──────────┐   ┌────────────┐  │
│  │ Sidecar  │   │ Router   │   │  SONA    │   │ 2 Hooks    │  │
│  │ process  │   │ @ruvector│   │ @ruvector│   │ pre + post │  │
│  └──────────┘   └──────────┘   └──────────┘   └────────────┘  │
│                                                                 │
│  ┌──────────┐   ┌──────────┐   ┌──────────────────┐           │
│  │ Health   │   │ Metrics  │   │ Fallback routing  │           │
│  │ endpoint │   │ store    │   │ (hardcoded table) │           │
│  └──────────┘   └──────────┘   └──────────────────┘           │
├─────────────────────────────────────────────────────────────────┤
│                    PHASE 2 (~300 LOC)                           │
│                                                                 │
│  ┌──────────────┐  ┌───────────┐  ┌───────────────────┐       │
│  │ Symbol index  │  │ EWC       │  │ CLAUDE.md pruning │       │
│  │ (tree-sitter) │  │ @ruvector │  │ (80 lines cut)    │       │
│  └──────────────┘  └───────────┘  └───────────────────┘       │
│  ┌──────────────────────────────────────────┐                  │
│  │ AIDefence consolidation (scanner.ts)     │                  │
│  │ Fix PII bug, deprecate ruvbot duplicate  │                  │
│  └──────────────────────────────────────────┘                  │
├─────────────────────────────────────────────────────────────────┤
│                    PHASE 3 (~400 LOC) — Hardening               │
│                                                                 │
│  ┌──────────────┐  ┌───────────┐  ┌───────────────────┐       │
│  │ Agent Booster │  │ MoE       │  │ Workflow isolation │       │
│  │ (real WASM)   │  │ attention │  │ (embedding prefix) │       │
│  └──────────────┘  └───────────┘  └───────────────────┘       │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────┐     │
│  │ Graph-node   │  │ Worker daemon │  │ Perf benchmarks  │     │
│  │ (dep graph)  │  │ (background)  │  │ (50+ sessions)   │     │
│  └──────────────┘  └──────────────┘  └──────────────────┘     │
├─────────────────────────────────────────────────────────────────┤
│              PHASE 4 (~340+ LOC) — Swarm (DEFERRED, ADR-010)    │
│              Blocked until Phase 3 exit criteria met            │
│                                                                 │
│  ┌──────────────┐  ┌───────────────┐  ┌──────────────────┐    │
│  │ V3 swarm     │  │ Agent type    │  │ Swarm token      │    │
│  │ primitives   │  │ specs         │  │ budget           │    │
│  │ (ADR-009)    │  │ (ADR-009)     │  │ (ADR-009)        │    │
│  └──────────────┘  └───────────────┘  └──────────────────┘    │
│  ┌──────────────┐  ┌───────────────┐  ┌──────────────────┐    │
│  │ Auto-synth   │  │ Meta-strategy │  │ GNN compress     │    │
│  │ trigger      │  │ learning      │  │ + federated      │    │
│  └──────────────┘  └───────────────┘  └──────────────────┘    │
└─────────────────────────────────────────────────────────────────┘
```

### V3 Convergence Map

```
┌─────────────────────────────────────────────────────────────────┐
│                CLAUDE-FLOW V3 (Architecture)                     │
│                                                                  │
│  ┌────────────────┐  ┌────────────────┐  ┌──────────────────┐  │
│  │ DDD Structure  │  │ Plugin System  │  │ MCP API (~20     │  │
│  │ (ADR-002) KEEP │  │ (ADR-004) KEEP │  │ tools) KEEP      │  │
│  └────────────────┘  └────────────────┘  └──────────────────┘  │
│                                                                  │
│  ┌────────────────┐  ┌────────────────┐  ┌──────────────────┐  │
│  │ TeammateTool   │  │ Headless       │  │ CLI Commands     │  │
│  │ (ADR-027) KEEP │  │ Executor KEEP  │  │ KEEP             │  │
│  └────────────────┘  └────────────────┘  └──────────────────┘  │
├─────────────────────────────────────────────────────────────────┤
│          HARNESS REPLACES (Implementation)                       │
│                                                                  │
│  ┌────────────────┐  ┌────────────────┐  ┌──────────────────┐  │
│  │ @claude-flow/  │  │ ruvector-      │  │ LocalSona-       │  │
│  │ integration    │  │ provider.ts    │  │ Coordinator      │  │
│  │ → real compose │  │ → NAPI direct  │  │ → real SONA      │  │
│  └────────────────┘  └────────────────┘  └──────────────────┘  │
│                                                                  │
│  ┌────────────────┐  ┌────────────────┐  ┌──────────────────┐  │
│  │ AgentDB        │  │ HNSW index     │  │ Fabricated       │  │
│  │ Adapter        │  │ (JS coin-flip) │  │ benchmarks       │  │
│  │ → real backend │  │ → real HNSW    │  │ → real metrics   │  │
│  └────────────────┘  └────────────────┘  └──────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

### ETL Pipeline Flow

```
research.db (148 sessions, 13,066 findings)
    │
    ▼ Phase 1: Extract
┌──────────────────────────────────┐
│  SELECT sessions + file_reads +  │
│  findings with weighted severity │
│  → trajectories.json             │
└──────────┬───────────────────────┘
           │
           ▼ Phase 2: Transform
┌──────────────────────────────────┐
│  Retroactive agent-type labels:  │
│  FACADE → facade-detector        │
│  CRITICAL → reader               │
│  0 findings → scanner            │
│  + embed task descriptions       │
│  + 0.7× confidence discount      │
└──────────┬───────────────────────┘
           │
           ▼ Phase 3: Load
┌──────────────────────────────────┐
│  sona.beginTrajectory()          │
│  sona.addStep() per file read    │
│  sona.endTrajectory(q * 0.7)    │
│  sona.forceLearn()               │
│  router.addIntent(patterns)      │
└──────────────────────────────────┘
           │
           ▼
  Sidecar starts with ~148 seeded
  trajectories, ~20-task warmup
  (vs ~50+ from cold start)
```

## Implementation

### ETL Script (runs once at setup, ~100 LOC)

Located at `etl/extract-trajectories.ts`. Reads research.db (read-only), writes `trajectories.json`. Uses `better-sqlite3` for DB access, same as the sidecar's metrics store.

Key implementation details:
- Query joins `sessions` → `file_reads` → `files` → `findings` with session-level grouping
- Quality score: `sum(weighted_severity) / file_count / 4.0`, normalized to [0, 1]
- Severity weights: CRITICAL=4, HIGH=3, MEDIUM=2, LOW/INFO=1
- Output format: array of `{taskDescription, steps[], quality}` objects
- Only extracts sessions with `files > 0` (filters empty/setup sessions)

### Sidecar Bootstrap Sequence (Phase 1, ~30 LOC addition to sidecar init)

```typescript
// sidecar.ts — startup sequence
async function bootstrap(sona: SonaEngine, router: Router) {
  const seedFile = path.join(__dirname, 'trajectories.json');
  if (!fs.existsSync(seedFile)) return;  // No seed data — cold start per C10

  const trajectories = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  let seeded = 0;
  for (const traj of trajectories) {
    const embedding = await embedder.embed(traj.taskDescription);
    const trajId = sona.beginTrajectory(embedding);
    for (const step of traj.steps) {
      sona.addStep(trajId, {
        context: step.filePath,
        action: step.retroactiveAgentType,
        quality: step.weightedSeverity / 4.0
      });
    }
    sona.endTrajectory(trajId, traj.quality * 0.7);
    seeded++;
  }
  sona.forceLearn();
  console.error(JSON.stringify({
    event: 'bootstrap_complete', seeded, source: 'research_db'
  }));
}
```

### Replay Test Script (Tier 1 validation, ~200 LOC)

```typescript
// test/replay-sessions.ts
for (const session of sessions) {
  const reads = db.prepare('SELECT * FROM file_reads WHERE session_id = ?').all(session.id);
  for (const read of reads) {
    const file = db.prepare('SELECT * FROM files WHERE id = ?').get(read.file_id);
    const harnessRoute = await router.route(file.relative_path, session.focus);
    const findings = db.prepare(
      'SELECT * FROM findings WHERE file_id = ? AND session_id = ?'
    ).all(read.file_id, session.id);
    const optimalRoute = computeOptimalRoute(findings);  // Based on finding patterns
    results.push({
      file: file.relative_path,
      harnessRoute,
      optimalRoute,
      match: harnessRoute === optimalRoute
    });
  }
}
const accuracy = results.filter(r => r.match).length / results.length;
console.log(`Routing accuracy: ${(accuracy * 100).toFixed(1)}%`);
assert(accuracy >= 0.60, `Accuracy ${accuracy} below 60% threshold`);
```

### Shadow Mode Toggle (~20 LOC in pre-task.sh)

```bash
# pre-task.sh — shadow mode check
if [ "$HARNESS_MODE" = "shadow" ]; then
  # Query sidecar but don't output the result — Claude routes normally
  curl -s --max-time 1 "${SIDECAR_URL}/route" \
    -H "X-Shadow: true" \
    -d "{\"task\": \"$DESCRIPTION\"}" 2>/dev/null
  # Empty output = no routing advice injected
else
  # Active mode — output routing advice to Claude
  RESULT=$(curl -s --max-time 1 "${SIDECAR_URL}/route" \
    -d "{\"task\": \"$DESCRIPTION\"}" 2>/dev/null)
  [ $? -eq 0 ] && [ -n "$RESULT" ] && echo "$RESULT"
fi
```

**Total estimated LOC for ADR-008 deliverables:** ~350 (ETL: 100, bootstrap: 30, replay test: 200, shadow toggle: 20). These are in addition to the ~600 LOC of Phase 1 core (ADR-001 through ADR-007 deliverables).

## Consequences

### Positive

- **Incremental proof.** Each phase proves a specific hypothesis before the next begins. If Phase 1's learning loop doesn't achieve 60% accuracy, we know before investing in Phases 2-4.
- **No data loss.** The ETL pipeline extracts from research.db (read-only). The 0.7× confidence discount prevents retroactive labels from dominating live learning. CLAUDE.md sections are preserved as Level 0 fallback until the harness proves it can replace them.
- **V3 convergence is additive, not destructive.** The harness adopts v3's architecture (DDD, plugins, MCP) and replaces only the broken integration implementations. V3's infrastructure (CLI, commands, hooks system) survives intact.
- **Honest validation.** Three testing tiers (replay → shadow → A/B) prevent deploying a harness that makes routing worse. The 60% accuracy gate is the same K34 threshold used in production.

### Negative

- **Phase 1 has no code-aware routing.** Without the symbol index (Phase 2), routing decisions are based on task descriptions alone — file-level context is missing. This limits Phase 1's accuracy ceiling.
- **ETL labels are retroactive, not ground truth.** All 148 historical sessions used `reader` agents. The retroactive labeling heuristic (FACADE findings → `facade-detector`, etc.) is plausible but unverified. The 0.7× discount mitigates but doesn't eliminate this uncertainty.
- **CLAUDE.md transition creates a dual-authority period.** Between Phase 1 (harness marker added) and Phase 2 (routing sections removed), Claude Code receives routing advice from both the harness hook output and CLAUDE.md text. These could conflict. Mitigation: Phase 1 harness marker includes "Harness routing takes precedence over CLAUDE.md routing tables."
- **V3 merger requires package renaming.** Publishing harness code as `@claude-flow/harness` or replacing `@claude-flow/integration` requires coordination with the v3 monorepo build system.

### Risks

- **Phase 1 fails the 60% accuracy gate.** If offline replay shows < 60% routing accuracy, the router's embedding model or training approach needs revision before live deployment. Mitigation: the replay test is cheap to run (no LLM calls); iterate on routing logic offline until the gate passes.
- **Shadow mode alters behavior through side effects.** Even in shadow mode, the sidecar processes route queries and records decisions. If shadow-mode logging causes sidecar slowdowns that affect other (non-shadow) hook calls, it's not truly transparent. Mitigation: shadow route queries run in a separate async path that doesn't block the health endpoint or learning ingestion.
- **V3 maintainer may reject harness findings.** The harness research produced 20 CRITICAL findings in v3 code. Presenting these as "your implementations are broken" may create resistance to convergence. Mitigation: frame the harness as a reference implementation, not a critique. Pull requests should fix specific issues, not rewrite packages.

## Alternatives Considered

### 1. Ship Everything at Once (Rejected)

Build all 4 phases as a single release. **Rejected:** this is exactly the pattern that produced the current 33K-line facade codebase. Per F17, 918 FACADE findings across the system confirm that scope expansion without validation produces code that exists but doesn't work.

### 2. Fork V3 Instead of Converge (Rejected)

Maintain the harness as a permanently separate project. **Rejected per M38:** the harness and v3 solve the same problem (compose @ruvector into a working system). Two parallel implementations of the same thing guarantees one becomes unmaintained. Convergence is hard but divergence is worse.

### 3. Skip ETL — Cold Start Only (Rejected)

Don't seed from the research DB; let SONA learn entirely from live sessions. **Rejected per L35:** cold start requires ~50+ decisions before SONA produces meaningful routing. With 148 sessions of existing data, seeding reduces warmup to ~20 decisions. The 0.7× confidence discount prevents seeded data from dominating live learning.

### 4. Strip CLAUDE.md Immediately (Rejected)

Remove all routing sections from CLAUDE.md at Phase 1 launch. **Rejected per L36:** the harness is unproven at Phase 1 launch. CLAUDE.md routing tables serve as K33 Level 0 degradation fallback. Phase-gated removal ensures there's always a fallback until the harness earns trust through shadow testing.

### 5. Replace Task Tool with TeammateTool Now (Rejected)

Switch to TeammateTool as the primary execution primitive. **Rejected per M37:** TeammateTool requires Claude Code >= 2.1.19 and may be feature-gated behind Statsig flags. The bridge code exists (~1,960 lines) but the underlying feature's stability is unknown. Design the `AgentExecutor` interface now, enable TeammateTool when stable.

### 6. Test with Synthetic Benchmarks Instead of Replay (Rejected)

Build synthetic test tasks instead of replaying real sessions. **Rejected per F19:** 148 real sessions with 13,066 findings are more convincing than synthetic tasks. Synthetic benchmarks test what we think the harness should handle; replay tests what it actually encounters.

## Verification

**Phase 1 gate (before live deployment):**
- Tier 1 replay: ≥ 60% routing accuracy across 148 sessions
- ETL pipeline produces valid `trajectories.json` (parseable, all sessions represented)
- Sidecar cold-starts with seeded data in < 5 seconds (per H26 startup budget)
- Shadow mode produces routing recommendations without injecting them into Claude context

**Phase 2 gate (before CLAUDE.md slimming):**
- Tier 2 shadow: ≥ 70% routing accuracy across 5+ live sessions
- EWC prevents accuracy regression when new task types are introduced (test by adding coding tasks after research-only seeding)
- Symbol index improves routing accuracy by ≥ 5 percentage points vs Phase 1

**Phase 3 gate (before swarm work begins — per ADR-010):**
- Tier 3 A/B: learned routing beats baseline by ≥ 10 percentage points over 50-decision window
- Workflow separation (research vs coding) produces distinct routing patterns
- Agent Booster uses real WASM (not `npx` subprocess)
- Single-agent harness has been running in production for 50+ sessions with stable metrics
- No degradation level drops below Level 3 for >5% of sessions

**Phase 4 gate (before declaring swarm convergence):**
- V3 swarm primitives verified against sidecar (ADR-009 Part 1)
- Harness code publishes as v3 package without breaking v3 build
- At least 3 of v3's CRITICAL findings resolved using harness reference
- Combined system passes v3's existing test suites
- 10+ swarm completions with non-null quality scores

## References

- **F17** — ADR-1 scope: sidecar + router + SONA + 2 hooks (~600 LOC)
- **F18** — Replace 33K-line hooks with 2 shell scripts (~60 lines)
- **F19** — Three-tier testing: offline replay, shadow mode, A/B
- **F20** — Every component has a bypass, never blocks Claude
- **L35** — Three-phase ETL pipeline with 0.7× confidence discount
- **L36** — Phase-gated CLAUDE.md slimming (~80 lines removed progressively)
- **M37** — Task tool is the right execution primitive for now
- **M38** — Harness becomes v3's integration layer, not a parallel track
- **E15** — Wrap Task tool via post-task hook (fix broken learning path)
- **G22** — Execution ordering deferred (SONA learns mapping, not sequencing)
- `NativeAccelerator.ts:60-70` — 11-component `Promise.allSettled` loading pattern
- `engine.rs:26-43` — SonaEngine::new() 1-arg constructor
- `headless-worker-executor.ts` — Headless worker process pool
- `ADR-027-teammate-tool-integration.md` — TeammateTool bridge specification
- `adr-reviews/forgotten-features-aidefence.md` — AIDefence capability audit (25 regex patterns, PII bug, dead types, duplicate implementations)
- ADR-001 through ADR-007 (this ADR synthesizes and sequences all prior decisions)
