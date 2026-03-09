# Per-ADR Detailed Reviews

**Date:** 2026-03-09
**Reviewer:** Claude Opus 4.6

---

## ADR-001: Sidecar Process Architecture

**Grade: A**

### Strengths
- Two-database architecture (harness.db vs research.db) is the right call. Different write patterns, different lifecycles, independent schema evolution.
- The 6-endpoint HTTP surface is minimal and sufficient. Replacing 100+ MCP tools and 7 competing routing systems with 6 focused endpoints is a massive simplification.
- Resource budget is realistic: ~80MB target, 200MB ceiling, 30-min auto-sleep. Based on actual component memory profiles, not guesses.
- harness.db schema is well-designed: 7 tables with appropriate indexes, BLOB storage for serialized state (HNSW, Fisher matrices).
- Package consolidation plan clearly lists what's kept (with LOC and rationale) vs what's eliminated.

### Weaknesses
- Lifecycle section assumes PID file + port allocation is sufficient for process management. No systemd/launchd integration, no auto-restart on crash (hooks attempt restart, but that's reactive).
- The "What we keep from ruv's design" table lists 12 components but doesn't specify which are Phase 1 vs later. Cross-reference with ADR-008 needed.
- No explicit decision about HTTP framework (raw `http.createServer`? Express? Fastify?). For 6 endpoints this shouldn't matter, but it's unspecified.

### Key Decision Points
- HTTP localhost over stdio/Unix socket/named pipe — well-reasoned. curl debuggability is a real advantage.
- Single `@agent-harness` package — correct. The 4-repo spread was the ecosystem's #1 integration failure.
- Latency targets (<200ms init, <15ms query, <2ms record, <500ms consolidate) are concrete and testable.

---

## ADR-002: Hook Bridge Design

**Grade: A**

### Strengths
- The 33,843-line → ~60-line reduction is the most dramatic simplification in the entire project. Well-justified by the process-per-call architecture being fundamentally wrong.
- Token budget per hook (370-510 tokens total vs 900+ current) with the 1,000-token ceiling is well-allocated.
- Dense `[TAG] key=value` format vs decorative ASCII tables — concrete examples showing 2x token efficiency with more actionable information.
- Shadow → Primary → Cutover deployment strategy avoids big-bang risk.
- `intelligence.cjs` PageRank memory retained as Level 1 degradation fallback — respects what actually works.

### Weaknesses
- The `guard.sh` blocking hook (sole blocker, exit 1) is Phase 2. This means Phase 1 has no dangerous-command protection via the harness. Current hooks may provide this — the transition plan should explicitly state what safety mechanisms exist during Phase 1.
- No specification for what happens when `$HARNESS_PORT` is not set and default 7420 is in use. The hook scripts use `${HARNESS_PORT:-7420}` but there's no port conflict detection in the scripts themselves (sidecar handles this via PID file).

### Key Decision Points
- 2 hooks for ADR-1 scope (pre-task + post-task) — correct minimum. These prove the learning loop hypothesis.
- Shell + curl over Node.js scripts — well-reasoned (200ms Node startup vs 5ms curl).
- `record.sh` producing zero output (silent observer) — smart token conservation.

---

## ADR-003: Learning & Feedback Loop

**Grade: A**

### Strengths
- The most important ADR in the set. Fixes the "single most damaging disconnect" (E15).
- Continuous quality scoring (`quality = findings × 0.5 + depth × 0.3 + severity × 0.2`) replaces binary `feedback(true/false)` — orders of magnitude better signal.
- Lock-free concurrency model is well-documented: `ArrayQueue` (crossbeam MPMC) → `parking_lot::RwLock` → `AtomicU64`. Each primitive's purpose is explained.
- Interruption safety analysis is thorough: each state layer's behavior on Ctrl+C is documented with recovery path.
- Cold-start seeding from research.db with 0.7× confidence discount — ensures real trajectories overtake synthetic within ~15 tasks.

### Weaknesses
- Quality score formula weights (0.5/0.3/0.2) are initial guesses. No rationale for why findings count is weighted 2.5x more than severity. Should be configurable.
- The `computeQuality` function expects structured output (`findings_count`, `lines_analyzed`, `has_critical_finding`) from the Task tool's output. How this structured data is extracted from raw agent output is unspecified. Agent output is free-form text — parsing it for quality signals is non-trivial.
- Background learning cycle frequency ("every 10 trajectories or 5 minutes") overrides native SONA's 1h default. The rationale (faster warm-up) is sound but the interaction with EWC++ decay rates should be validated.

### Key Decision Points
- Native `@ruvector/sona` over TS facade — correct. The native API supports per-step scalar rewards; the TS facade only has `feedback(true/false)`.
- Session-end aggregation (ADR-007 Layer 2) delays learning but prevents contamination — right trade-off.
- Router composition (HNSW → SONA → keyword → default) is a clean cascade.

---

## ADR-004: Model Routing & Determinism

**Grade: A-**

### Strengths
- "Accept routing as advisory" is the correct architectural posture. Claude Code provides no mechanism to enforce model selection on Task calls.
- Divergence learning (when Claude overrides, track whether the override produced better outcomes) is sophisticated — the router learns from Claude's judgment.
- Three-layer idempotency (in-flight registry → hook event dedup → DB write dedup) addresses the verified duplicate problem (file_id 340/session 88 with 3 duplicate rows).
- Priority-ordered enrichment with drop semantics (Priority 7 dropped first, Priority 1 never dropped) is elegant.
- Template versioning via content hash enables learning whether template changes improve outcomes.

### Weaknesses
- The D12 prompt budget section overlaps significantly with ADR-005. The 1,000-token ceiling is defined in both places. Should have a single source of truth with cross-reference.
- In-flight registry (`Map<key, WorkUnit>`) is memory-only and lost on sidecar crash. This is acknowledged but the fallback (Layer 3 DB dedup) catches duplicates at a coarser granularity. The gap between Layer 1 loss and Layer 3 catch-up could allow some duplicate work.
- Canary instruction ("confirm your assignment by stating the file path") costs ~20 tokens of output and may become noise. The self-disabling mechanism (>95% compliance → disable) is mentioned but not specified.

### Key Decision Points
- Advisory routing over enforcement — forced by architecture, but turned into a feature via divergence learning.
- 4-chars/token heuristic over tiktoken — pragmatic. 10% error is within the budget's margin.
- Cost-adjusted outcomes (not just success/failure) for router prior updates — prevents "opus for trivial tasks" drift.

---

## ADR-005: Token Budget & Observability

**Grade: A**

### Strengths
- The metrics integrity rule ("All metrics MUST be measured from real data. If unavailable, return null.") is the cultural break this project needs from the ruvnet ecosystem's `Math.random()` and `+= 200` patterns.
- Break-even analysis (3x-9x return on token investment) is honest — presented with ranges, not fabricated point estimates.
- CLAUDE.md pruning is phase-gated on metrics: sections only removed when the harness proves it can replace them. If routing accuracy drops, pruned sections are restored.
- Progressive disclosure by agent type (not every agent gets every slot) avoids waste.
- The sidecar is explicitly reactive, not proactive — no background workers stealing resources. Clean separation.

### Weaknesses
- "No dashboard in MVP" is correct, but `harness metrics --session 42` implies a CLI command that isn't specified in ADR-001's endpoint list. Is this a sidecar endpoint or a standalone script?
- Memory ceiling enforcement (evict oldest trajectories, compact HNSW) has no specification for how HNSW compaction works with `@ruvector/core`. Is there an API for selective vector removal?
- The 10 metrics are well-defined but `waste.misroutes` ("agent re-dispatched with different type") requires detecting re-dispatch — which implies the in-flight registry (ADR-004) is working. Circular dependency.

### Key Decision Points
- 1,000-token ceiling with 300-token reserve — bounded but flexible.
- Adopting 5 genuine metrics from ruv's `metrics.ts` — reuse what works, discard what's fabricated.
- Auto-sleep at 30 minutes — matches research session burst patterns.

---

## ADR-006: Symbol Index & Code Intelligence

**Grade: A-**

### Strengths
- E16 revision is well-argued: symbols stay in research.db (FK integrity with files table), embeddings in harness.db (large, regenerable, sidecar-only).
- Git-diff incremental rebuild is the right strategy — full rebuilds of 6,400+ files are too expensive for session start.
- One-session staleness tolerance is explicitly documented as a deliberate trade-off, not an oversight.
- Manifest format example (`[SYM] @ruvector/sona/src/engine.rs`) is compact and informative within 400-token budget.

### Weaknesses
- The indexer writes to research.db, but research.db is described as "agent-owned" (written by Claude Code Task agents) in ADR-001. The indexer is a batch job running in the sidecar process — this creates a write-ownership exception that should be explicitly acknowledged.
- Cross-DB ID drift risk (symbol_embeddings.symbol_id in harness.db referencing symbols.id in research.db) is identified but the mitigation ("clear symbol_embeddings whenever the indexer deletes symbols") requires the sidecar to detect indexer deletions — no mechanism is specified.
- Import extraction (Phase 2) uses tree-sitter queries that are language-specific. The TS_IMPORT_QUERY example is TypeScript-only. Rust `use` statements and Python `import` statements need different queries — not specified.

### Key Decision Points
- Index only our code (4 repos), not node_modules — correct boundary.
- Git-diff over file-watcher — matches research workflow (code changes between sessions, not during).
- Symbol embeddings deferred to Phase 4 (post-MVP) — top-10 by heuristic is sufficient initially.

---

## ADR-007: Resilience & Multi-Tenancy

**Grade: A+**

### Strengths
- The most sophisticated and well-reasoned ADR in the set.
- 5-level degradation hierarchy is clean: each level has clear "what works" and "what's lost." Level 0 (sidecar dead) = current behavior, so the worst case is the status quo.
- Accuracy-gated circuit breaker (K34) is a genuine innovation: routing quality, not just operation success/failure. The 60% threshold is derived from analysis (random = 12.5%, hardcoded = 40-50%, so learned must beat 60%).
- Mock embedding detection (`verifyEmbeddingQuality` with related/unrelated similarity comparison) prevents hash-based embeddings from silently corrupting routing.
- Three-layer session isolation (DB undo → quality-gated aggregation → statistical resilience) provides defense in depth.
- Shared sidecar for multiple Claude Code instances with session-tagged requests — correct design.

### Weaknesses
- Session trajectory buffer (Layer 2) delays learning until session end. For long sessions (2+ hours), this means the sidecar routes all tasks without learning from any of them during the session. A mid-session checkpoint (e.g., every 30 minutes if quality ≥ 0.5) would improve responsiveness.
- Workflow prefix (`[research]`, `[coding]`) added to task descriptions before embedding may shift embedding semantics. The risk is acknowledged but the mitigation ("measure cosine similarity of prefixed vs unprefixed") has no triggering condition — when does this measurement happen?
- PID file with advisory `flock` — advisory locks are not respected by all processes. A crashed sidecar leaves a stale PID file. The mitigation (port-based liveness check on connection failure) is specified but adds latency to the second instance's startup.

### Key Decision Points
- Quality-gated aggregation over real-time trajectory submission — contamination protection is worth the learning delay.
- Shared sidecar over per-instance sidecar — saves resources, enables federated learning, avoids SQLite write contention.
- 10% baseline probe rate — continuous A/B comparison is built into the system. Elegant.

---

## ADR-008: Phasing, Migration & Convergence

**Grade: A**

### Strengths
- Four-phase rollout with explicit exit criteria per phase. Each phase proves a specific hypothesis before the next begins.
- ETL pipeline (extract → transform → load) from 148 research sessions is well-specified. Retroactive agent-type labeling with 0.7× confidence discount is methodologically sound.
- V3 convergence plan is the most politically delicate decision in the set. "Adopt v3's architecture, replace v3's implementations" threads the needle correctly.
- "Who wins on conflicting decisions" table is brave and explicit — 7 conflicts, harness wins all 7, with citations.
- CLAUDE.md transition is phase-gated on metrics. No sections removed until the harness proves competence.

### Weaknesses
- Phase timeline is unspecified. ADR-008 describes scope and exit criteria but no calendar estimates. This is probably intentional (avoid deadline-driven facades) but makes resource planning difficult.
- V3 merger (Phase 2-4) requires "coordination with the v3 monorepo build system." This is handwaved — who does this? Is there a v3 maintainer to coordinate with?
- The replay test script (~200 LOC) is pseudocode. The `computeOptimalRoute(findings)` function is referenced but not specified — it's the core of the 60% accuracy evaluation, and its definition determines whether the gate is meaningful.

### Key Decision Points
- Task tool as the execution primitive — correct. Simplicity prevents the harness from becoming a distributed systems project.
- Build harness standalone first, converge with v3 later — avoids the monorepo coupling trap during initial development.
- 60% accuracy gate before live deployment — measurable, honest, and grounded in the K34 threshold.

---

## ADR-009: Swarm Coordination & Agent Registry

**Grade: A-**

### Strengths
- Correctly identifies the "blind spot" in ADRs 001-008: per-agent optimization without swarm-level coordination.
- Adopts v3's ~14K LOC of real swarm code rather than rebuilding — the ratio is right (~340 new LOC on top of ~14K adopted).
- Agent type specification table formalizes what was implicit: model tiers, token ceilings, tool allowlists, escalation targets per agent type.
- Swarm-level token budget with auto-synthesis trigger at 90% consumption prevents runaway swarms.
- Model escalation on failure (same-tier → tier-up → escalation-target → permanent fail with partial results) is well-designed.

### Weaknesses
- Positioned as Phase 2 work, but swarm coordination is how the harness is actually used (research sessions spawn swarms). Phase 1 without swarm awareness means the sidecar only sees individual Task tool invocations with no swarm context.
- The v3 swarm primitives are adopted "as-is" but the verification step (2a: "Verify v3 swarm primitives work with sidecar") has no definition of what "work" means. Integration testing criteria needed.
- SwarmCompletionMonitor uses a 5-second polling loop — this is the first polling pattern in the entire architecture. Everything else is event-driven or request-driven. Should be event-triggered from post-task hooks instead.
- Multi-swarm priority ordering (security > coding > research > documentation) is arbitrary. No justification for why security tasks should preempt coding tasks for agent slots.

### Key Decision Points
- Advisory swarm coordination (consistent with ADR-004's advisory routing) — the orchestrating Claude makes final decisions.
- Swarm-level meta-strategy learning — captures composition patterns, not just per-task routing. Closes the "orchestra stays dumb" gap.
- Partial result preservation on failure — synthesis gets both complete and partial results with clear labeling.

---

## DDD Bounded Context Map

**Grade: A-**

Well-structured with 5 contexts correctly derived from the research questions. Context relationships (Conformist, Customer-Supplier, Shared Kernel) are appropriate. The map correctly identifies the Hook Bridge as an Anti-Corruption Layer.

Missing: the Swarm context (added in ADR-009) is not reflected in the DDD map, which was written before ADR-009. Should be updated to include the swarm coordination context as a sixth bounded context with Customer-Supplier relationship to Sidecar Core.
