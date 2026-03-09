# ADR-004: Model Routing & Determinism

**Status:** Proposed
**Date:** 2026-03-08
**Deciders:** Engineering
**Related:** ADR-001 (Sidecar Architecture), ADR-002 (Hook Bridge), ADR-003 (Learning Loop), ADR-005 (Token Budget)
**Derived from:** Questions D11, D12, D13

---

## Context

The harness must make three decisions every time Claude dispatches a sub-agent: which model to use (D11), how much context to inject (D12), and how to handle duplicate or repeated work (D13). All three share a common constraint: **the harness cannot enforce behavior on the LLM — it can only advise and observe.**

### Current State (Verified)

**1. Routing is advisory with no enforcement mechanism (D11).**

The `UserPromptSubmit` hook fires `hook-handler.cjs route`, which calls `router.routeTask(prompt)` and outputs the result as an ASCII table (`hook-handler.cjs:74-94`). This output appears in Claude's context as a `<system-reminder>`. However:

- The `[TASK_MODEL_RECOMMENDATION]` tag is generated at `hooks.ts:1556` (CLI) and `hooks-tools.ts:1047` (MCP) — neither invoked by the `UserPromptSubmit` hook. The tag requires Claude to voluntarily call `claude-flow hooks model-route`, which is the same agent that might ignore the result.
- Claude Code's hook system provides no mechanism to intercept, modify, or reject a Task tool call's `model` parameter.
- The `hooks_model-outcome` MCP tool exists for recording outcomes but has no deduplication — calling it twice records two outcomes.
- The hook handler wraps all handlers in try/catch that logs `[WARN]` but never exits non-zero (`hook-handler.cjs:214-219`). Routing failures produce warnings but never block execution.

**2. Prompt context grows without bounds (D12).**

Agent prompts currently receive ~9,500 tokens of overhead before reading a single line of code:

| Component | Tokens |
|-----------|--------|
| Root `~/CLAUDE.md` | ~2,235 |
| Research `CLAUDE.md` | ~5,172 |
| Local `CLAUDE.md` | ~510 |
| Agent template (reader.md) | ~1,606 |
| **Total overhead** | **~9,523** |

There is no token budget tracking, no drift detection, and no mechanism to measure when accumulated context degrades agent performance. The harness wants to add routing metadata, symbol manifests, and session state — each individually reasonable but collectively threatening to push overhead past the point of diminishing returns.

**3. Hooks fire twice with no deduplication (D13).**

The settings configure both `TaskCompleted` and `TeammateIdle` to fire the same `post-task` handler. Both can trigger for the same agent completion, feeding a double-positive reward signal into the learning system. Beyond hooks:

- `file_reads` and `findings` tables lack UNIQUE constraints — duplicate agent runs create duplicate rows.
- Confirmed duplicate `file_reads` exist: file_id 340/session 88 has 3 duplicate rows; 4 other file/session pairs have 2 duplicates each.
- The additive `lines_read = lines_read + ?` pattern double-counts when hooks fire twice.
- No in-flight work tracking exists anywhere in the system.

**The cost of doing nothing:** Routing recommendations get ignored without learning. Prompt overhead grows unchecked. Duplicate work wastes tokens and corrupts learning signals.

---

## Decision

**Accept routing as advisory, implement structured prompt budgets with drop semantics, and add idempotency at three layers (in-flight registry, hook event dedup, DB write dedup).**

The harness observes and compensates for non-determinism rather than trying to eliminate it. Claude will sometimes ignore routing directives. Prompts will sometimes push context limits. Hooks will sometimes fire twice. The harness detects, compensates, and learns from each divergence.

---

## Architecture

### D11: Advisory Routing with Divergence Learning

```
┌──────────────────────────────────────────────────────────┐
│                  ROUTING LIFECYCLE                         │
│                                                           │
│  ┌─────────────┐    ┌─────────────┐    ┌──────────────┐  │
│  │  PRE-TASK    │───►│  CLAUDE     │───►│  POST-TASK   │  │
│  │  Hook        │    │  DECIDES    │    │  Hook        │  │
│  └──────┬──────┘    └──────┬──────┘    └──────┬───────┘  │
│         │                  │                   │          │
│    Emit routing       May follow or       Record actual   │
│    directive          override             model used     │
│         │                  │                   │          │
│         ▼                  │                   ▼          │
│  ┌─────────────┐           │          ┌──────────────┐   │
│  │  Sidecar     │◄──────────┘─────────►│  SONA        │   │
│  │  Router      │   compare             │  Trajectory  │   │
│  └─────────────┘   recommended          └──────────────┘  │
│                    vs actual                               │
└──────────────────────────────────────────────────────────┘
```

**Routing flow:**

1. **Pre-task:** Sidecar's native router (composing `@ruvector/hnsw_router` for semantic matching with learned priors per C9) selects a model. The hook emits a compact directive: `[ROUTING] model=sonnet confidence=0.87 reason="code-analysis"`. This replaces the current `router.cjs` (63 LOC, regex pattern matching that routes to agent types, not models).

2. **Claude decides:** Claude may follow or override. No enforcement — by design.

3. **Post-task:** The hook records which model was actually used and the task outcome. The sidecar compares recommended vs actual.

4. **Divergence learning:** When Claude overrides:
   - Record as a SONA trajectory with `outcome: 'escalated'`
   - Track override frequency per task category
   - If Claude consistently overrides for a category (>50% over 20+ observations), update the router's priors — Claude may have better judgment for that category
   - If the override correlates with worse outcomes, increase the routing confidence threshold for that category

**Key constraint:** Per D11, Claude Code does not expose a `PreToolUse` hook that can reject Task tool calls. If this changes in the future, the harness can add model validation as a blocking check.

### D12: Structured Prompt Budget with Drop Semantics

The harness assembles agent context within a **priority-ordered enrichment budget** that drops low-priority sections when space is exhausted.

**Budget allocation per agent tier:**

| Tier | Model | Total Context | Template | Enrichment | Work Budget |
|------|-------|---------------|----------|------------|-------------|
| Haiku | haiku | ~32K | 1K max | 500 max | ~30K |
| Sonnet | sonnet | ~128K | 2K max | 2K max | ~124K |
| Opus | opus | ~200K | 3K max | 5K max | ~192K |

The "enrichment budget" is the harness's allocation — all harness-injected content must fit within this ceiling (respecting the 1,000-token hard cap from H24).

**Priority-ordered enrichment (drop order: lowest priority dropped first):**

```
Priority 1 (never drop): Template core instructions
Priority 2 (never drop): Assignment parameters (file path, session ID)
Priority 3 (drop last):  Schema reminders (DB column names)
Priority 4:              Prior findings for this file (dedup context)
Priority 5:              Symbol manifest (top-10 signatures)
Priority 6:              Routing metadata (model, confidence)
Priority 7 (drop first): Session context (other agents' status)
```

If priority 5–7 don't fit within the enrichment budget, they are silently dropped. The agent functions correctly with less context — just with reduced optimization.

**Token estimation:** The harness uses 4 chars/token approximation at assembly time. No need for exact tokenization — a 10% margin is acceptable for budget enforcement.

**Drift detection:** Include a canary instruction at the end of each template: "Before starting work, confirm your assignment by stating the file path and target depth." If the agent omits this confirmation, the prompt may be too long for the model to attend to template instructions. The sidecar records drift events for observability.

**Template versioning:** Each template gets a content hash stored as `(template_hash, enrichment_hash, outcome)`. This lets the learning loop measure whether a template change or enrichment addition improved or degraded agent outcomes.

### D13: Three-Layer Idempotency

```
┌──────────────────────────────────────────────────────────┐
│                  IDEMPOTENCY LAYERS                       │
│                                                           │
│  Layer 1: IN-FLIGHT REGISTRY (prevents duplicate work)    │
│  ┌──────────────────────────────────────────────────────┐ │
│  │  Map<key, WorkUnit>                                   │ │
│  │  key = `${sessionId}:${fileId}:${depth}`              │ │
│  │  Check before dispatching → skip or queue if exists   │ │
│  └──────────────────────────────────────────────────────┘ │
│                                                           │
│  Layer 2: HOOK EVENT DEDUP (prevents double-fire)         │
│  ┌──────────────────────────────────────────────────────┐ │
│  │  Set<eventId> with 60-second TTL                      │ │
│  │  Claude Code provides event ID in hook stdin JSON     │ │
│  │  Duplicate events silently dropped                    │ │
│  └──────────────────────────────────────────────────────┘ │
│                                                           │
│  Layer 3: DB WRITE DEDUP (prevents duplicate records)     │
│  ┌──────────────────────────────────────────────────────┐ │
│  │  State tables: UPSERT semantics (DB handles it)       │ │
│  │  Log tables: application-level check before insert    │ │
│  │  Learning signals: dedup by (task_id, outcome)        │ │
│  └──────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────┘
```

---

## Implementation

### D11: Routing Integration (~80 LOC in sidecar)

The sidecar exposes a single routing endpoint consumed by hook scripts (ADR-002):

**`POST /route`** — Called by pre-task hook. Input: task prompt (first 200 chars), task type, agent template hash, session context. Output: model recommendation + confidence + reason + enrichment payload (fits within tier budget). Uses native `@ruvector/hnsw_router` (Rust, HNSW-based semantic matching) composed with learned SONA priors per C9. This replaces the current `router.cjs` (63 LOC, regex pattern matching) and subsumes the more sophisticated but still TypeScript-only `model-router.ts` (687 LOC, keyword indicators + heuristic scoring).

The `/route` response includes enrichment data (symbol manifests, session state, learning hints) assembled within the tier's enrichment budget. This eliminates the need for a separate `/enrich` endpoint — one HTTP round-trip per hook call, not two.

**Divergence tracking is handled within `POST /learn`** (called by post-task hook, per ADR-002). When the post-task hook sends the outcome, the `/learn` handler:
1. Records the trajectory in SONA (ADR-003)
2. Computes divergence: `recommended !== actual`
3. If divergence, logs to `harness.db` table `routing_divergences`:

```sql
CREATE TABLE routing_divergences (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL,
    task_category TEXT NOT NULL,
    recommended_model TEXT NOT NULL,
    actual_model TEXT NOT NULL,
    outcome TEXT NOT NULL,  -- 'success' | 'failure' | 'partial'
    created_at TEXT DEFAULT (datetime('now'))
);
```

4. Periodically (every 20 observations per category), recomputes router priors:

```sql
-- If Claude's overrides succeed more often than the router's picks,
-- update priors for that category
SELECT
    task_category,
    COUNT(*) FILTER (WHERE recommended_model = actual_model AND outcome = 'success') as router_wins,
    COUNT(*) FILTER (WHERE recommended_model != actual_model AND outcome = 'success') as claude_wins
FROM routing_divergences
WHERE task_category = ?
GROUP BY task_category;
```

### D12: Prompt Assembly (within /route handler, ~120 LOC)

Prompt enrichment is assembled as part of the `/route` response, not as a separate endpoint. The handler:

1. Looks up template by hash → retrieves enrichment budget for its tier
2. Builds sections in priority order, accumulating token estimates
3. Stops when budget exhausted; records which priorities were dropped
4. Returns assembled enrichment as compact `[TAG] key=value` lines (per B5)

```typescript
interface RouteResponse {
    model: string;
    confidence: number;
    reason: string;
    enrichment: EnrichmentSection[];
    totalTokens: number;
    droppedPriorities: number[];  // which priorities were dropped
}

interface EnrichmentSection {
    priority: number;
    tag: string;       // e.g., '[SYMBOLS]', '[ROUTING]', '[SESSION]'
    content: string;
    tokens: number;    // estimated
}
```

### D13: Idempotency Implementation (~100 LOC in sidecar)

**In-flight registry** — In-memory `Map` keyed by `${sessionId}:${fileId}:${depth}`:

```typescript
interface WorkUnit {
    id: string;              // UUID
    agentId: string;         // Task tool agent identifier
    fileId: number;
    sessionId: number;
    depth: string;           // 'SURFACE' | 'DEEP'
    startedAt: number;
    status: 'in-flight' | 'completed' | 'failed';
}
```

Before dispatching, the harness checks: is there an in-flight or completed unit for this key? If completed at equal-or-greater depth → skip, return existing findings. If in-flight → queue. If completed at lesser depth (SURFACE → DEEP) → dispatch as "deepening" read.

**Hook event dedup** — `Set<string>` with TTL eviction (60 seconds). Each hook invocation carries an event ID in the stdin JSON from Claude Code. The sidecar checks the set before processing.

**Idempotent `lines_read` update** — Replace the additive pattern with a recompute:

```sql
-- CURRENT (non-idempotent, double-counts on repeat):
UPDATE files SET lines_read = lines_read + ? WHERE id = ?;

-- REPLACEMENT (idempotent, always correct):
UPDATE files SET lines_read = (
    SELECT COALESCE(SUM(fr.lines_read), 0)
    FROM file_reads fr WHERE fr.file_id = files.id
) WHERE id = ?;
```

**Learning signal dedup** — The sidecar's SONA integration tracks `(task_id, outcome)` pairs. A second `feedback()` call for the same task_id is silently dropped, preventing the `TaskCompleted` + `TeammateIdle` double-fire from corrupting training data.

---

## Consequences

### Positive

1. **Routing improves over time.** Divergence learning means the router adapts to Claude's actual behavior rather than fighting it. Categories where Claude consistently overrides get updated priors.
2. **Prompt overhead is bounded.** The 1,000-token enrichment ceiling (H24) with priority-ordered drops ensures the harness never degrades agent performance through excessive context.
3. **No duplicate work or corrupted signals.** Three-layer idempotency eliminates duplicate `file_reads`, double-counted `lines_read`, and double-positive SONA trajectories.
4. **Graceful under failure.** If routing fails → no directive emitted, Claude picks its own model. If enrichment fails → agent runs with template only. If dedup fails → worst case is a duplicate record (the current baseline). Per F20: every component has a bypass.

### Negative

1. **Routing compliance is probabilistic.** The harness cannot guarantee Claude follows directives. Measured compliance is ~80% — some waste from mis-routing is structurally unavoidable until Claude Code exposes blocking hooks.
2. **Token estimation is approximate.** The 4-chars/token heuristic has ~10% error. Enrichment sections near the budget boundary may occasionally exceed or underutilize the ceiling.
3. **In-flight registry is memory-only.** A sidecar crash loses the registry. Restarted sessions may re-dispatch work. Mitigation: the DB-level dedup (Layer 3) catches duplicates even if Layer 1 is lost.

### Risks

1. **Router prior drift.** If Claude's overrides are consistently wrong but happen to succeed (e.g., using opus for trivial tasks — works but wastes budget), the router learns bad priors. Mitigation: track cost-adjusted outcomes, not just success/failure. Weight by token expenditure.
2. **Canary instruction overhead.** The drift detection canary ("confirm your assignment") costs ~20 tokens of output per agent and may become noise. Monitor canary response rate; disable if compliance exceeds 95%.

---

## Alternatives Considered

### D11: Enforce routing via CLAUDE.md "MUST" directives

Rejected. The CLAUDE.md already contains "Claude-flow's model routing is the AUTHORITATIVE model selector" with "ALWAYS use the model specified." Despite this, overrides occur. Stronger language in CLAUDE.md yields diminishing returns — the constraint is architectural (no blocking hook), not instructional.

### D11: Budget-cap as indirect enforcement

Considered but deferred. Injecting token budget hints ("Use sonnet; budget: 50K tokens") could cause expensive Task calls to naturally terminate. This is indirect enforcement but real — a haiku-budget task that runs on opus will exhaust its budget faster. Worth exploring in ADR-005 alongside the token budget system, but premature to mandate here.

### D12: Exact tokenization via tiktoken

Rejected for the harness's enrichment assembly. Tiktoken adds ~2ms per call and requires a WASM or native module. The 4-chars/token heuristic has ~10% error, which is acceptable when the budget already includes margin. Exact tokenization may be warranted later for template versioning experiments where precision matters.

### D12: Dynamic prompt templates

Considered: templates that shrink their own instructions based on available context. Rejected as over-engineering. The priority-ordered drop system achieves the same goal more simply — the template stays fixed, and the harness controls what supplementary context fits.

### D13: WAL-based transaction boundaries around agent work

Considered: wrapping each agent's entire lifecycle in a SQLite transaction. Rejected because agents run asynchronously via Task tool — the sidecar cannot hold a transaction open for the duration of an agent's work (seconds to minutes). The in-flight registry + post-hoc dedup achieves the same result without long-lived transactions.

### D13: Event sourcing for full replay

Considered: recording every hook event as an immutable log for replay. Rejected as over-engineering for the current scale. The in-flight registry + 60-second TTL dedup handles the practical problem (double-fires within seconds). Full event sourcing may be warranted if the harness needs offline analysis of hook event sequences.

---

## Verification

Per F19's three-tier testing strategy:

### Tier 1: Offline Replay

- Replay the 148 recorded research sessions against the prompt assembler. Verify that enrichment sections fit within tier budgets and that drop order is correct.
- Inject synthetic duplicate hook events. Verify the dedup layer drops them and the DB contains no duplicate rows.
- Replay routing divergence scenarios. Verify prior updates converge toward Claude's actual preferences.

### Tier 2: Shadow Mode

- Run the routing, enrichment, and dedup systems alongside (but not replacing) the current hook infrastructure. Compare:
  - Routing recommendations vs Claude's actual choices (establish baseline compliance rate)
  - Enrichment token counts vs the 1,000-token ceiling (verify no overruns)
  - Duplicate detection rate (how many double-fires does the current system actually produce?)

### Tier 3: A/B Testing

- Run parallel research sessions: one with harness enrichment, one without. Measure:
  - Agent accuracy (are findings better with symbol manifests and session context?)
  - Token efficiency (does the enrichment overhead pay for itself in reduced mis-routing?)
  - Duplicate work rate (does in-flight tracking reduce redundant file reads?)

---

## References

- **D11** (Routing enforcement): `hook-handler.cjs:74-94` (route handler), `hooks.ts:1556` (CLI tag), `hooks-tools.ts:1047` (MCP tag), `router.cjs` (63 LOC, current regex router), `model-router.ts` (687 LOC, v3 heuristic router), `ruvllm-wasm/src/hnsw_router` (native HNSW router)
- **D12** (Prompt drift): H24 (1,000-token ceiling), B5 (dense `[TAG]` format), F17 (harness scope)
- **D13** (Idempotency): G23 (atomic trajectories), C8 (two-phase scoring), E16 (DB ownership), L35 (ETL pipeline)
- **ADR-001**: Sidecar process model (endpoints, lifecycle)
- **ADR-002**: Hook bridge (shell scripts that relay to sidecar)
- **ADR-003**: Learning loop (SONA trajectory pipeline that consumes routing divergence signals)
- **ADR-005**: Token budget (1,000-token ceiling, metrics definitions)
