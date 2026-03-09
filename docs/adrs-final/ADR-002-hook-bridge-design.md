# ADR-002: Hook Bridge Design

**Status:** Proposed
**Date:** 2026-03-08
**Deciders:** Engineering
**Related:** ADR-001 (Sidecar Architecture), ADR-005 (Token Budget), ADR-007 (Resilience)
**Supersedes:** Existing 33K-line hook infrastructure (not deleted — runs parallel until deprecated)
**Derived from:** Questions B4, B5, B6, F18

---

## Context

Claude Code's hook system is the **sole automatic integration point** between the host process and external tooling. Hooks fire shell commands on events (`PreToolUse`, `PostToolUse`, `SessionStart`, `Stop`, etc.) and inject their stdout as `<system-reminder>` text into Claude's context.

The current hook infrastructure spans **33,843 lines** across three repos:

| Repository | Lines | Key Files |
|------------|-------|-----------|
| claude-flow | 19,296 | `hooks.ts` (4,529 LOC), `learning-service.mjs` (1,144), `statusline.cjs` (742), `hook-handler.cjs` (229) |
| agentic-flow | 5,035 | Helpers, `confirm-hooks.mjs`, P2P swarm hooks |
| ruvector | 9,512 | `post-rust-edit.sh`, `rust-check.sh`, project-specific dev hooks |

**Verified problems:**

1. **Silent failure by design (B4).** Every hook command ends with `2>/dev/null || true` (verified in `settings copy.json:111-173`). Three independent defensive layers suppress all failures: config-level (`continueOnError: true` in SKILL docs), process-level (try-catch returning null in `hook-handler.cjs`), and shell-level (`|| true`). These layers exist because process-per-call spawning is inherently unreliable.

2. **Decorative output wastes tokens (B5).** Hooks emit pretty-printed ASCII box-drawing tables consuming ~300 tokens per agent lifecycle. The only actionable content is the `[TASK_MODEL_RECOMMENDATION]` tag (generated at `hooks.ts:1556` and `hooks-tools.ts:1047`), which is based on keyword matching rather than semantic embedding.

3. **Per-call process spawning (B6).** Hook shell scripts call `npx agentic-flow@alpha hooks <cmd>` (verified in `guidance-hook.sh:8`) or `node .../cli.js hooks <cmd>` (verified in `settings copy.json:116`). Each invocation pays 200–700ms, broken down as: npm resolve ~100-300ms, Node.js bootstrap ~50-100ms, CLI parse ~20-50ms, MCP connect ~50-200ms, actual work ~5-50ms. **95% of time is infrastructure, not computation.** A single agent lifecycle triggers ~15 hook calls, totaling **3–10 seconds of overhead**.

   Note: Two distinct hook configurations exist — "Type 1: Shipped Product" (`plugin/hooks/hooks.json` with `continueOnError`, uses `npx`) and "Type 2: Dev Environment" (`.claude/settings.json` with hardcoded paths, uses `node` directly at ~50-200ms). The dev environment hooks are already faster; the replacement mainly benefits shipped-product hooks.

4. **Learning path never wired.** Post-task hooks were designed to feed outcomes into SONA's trajectory pipeline. In practice, `hook-handler.cjs` dispatches to local helper stubs that never invoke `SonaEngine`. SONA has processed exactly 1 trajectory across the entire system lifetime.

---

## Decision

**Replace the 33,843-line hook infrastructure with shell scripts (~60 LOC for ADR-1 scope, ~120 LOC for full 8-hook surface) that relay events to the persistent sidecar (ADR-001) via HTTP localhost.**

### Core Principles

1. **Never block Claude.** All HTTP calls use `--max-time 2` with silent failure. If the sidecar is down, hooks produce no output and Claude proceeds normally (per F20, K33 Level 0 — sidecar dead = raw Claude Code).

2. **Token budget is the constraint, not hook count.** With HTTP at <5ms per call, even 8 hooks add only ~40ms latency. The real limit is the **1,000-token ceiling** (H24) for all harness output per turn.

3. **Dense over decorative.** Replace ASCII tables (~300 tokens) with `[TAG] key=value` directives (~150 tokens) carrying more actionable information (embedding confidence, symbol context, dependency data, success history).

4. **Closed-loop, not open-loop.** The sidecar knows what it recommended (pre-task), sees what Claude dispatched (post-task), and records divergence for SONA training. The broken learning stub becomes real trajectory recording.

---

## Architecture

### Hook Bridge as Anti-Corruption Layer

```
┌──────────────┐                         ┌──────────────────────┐
│  Claude Code  │  hook events            │     Sidecar (ADR-001) │
│  (host)       │  (shell invocation)     │     localhost:7420    │
│               │                         │                      │
│  PreToolUse ──┼──► pre-task.sh ──HTTP──►│  POST /route         │
│  PostToolUse ─┼──► post-task.sh ─HTTP──►│  POST /learn         │
│  PreToolUse ──┼──► guard.sh ───HTTP────►│  POST /guard         │
│  PostToolUse ─┼──► record.sh (silent)──►│  POST /record        │
│  SessionStart ┼──► init.sh ────HTTP────►│  POST /init          │
│  Stop ────────┼──► shutdown.sh ─HTTP───►│  POST /shutdown      │
│               │                         │                      │
│  stdout ◄─────┼──── dense [TAG] text ◄──┤  response body       │
│  (system      │                         │                      │
│   reminder)   │                         │                      │
└──────────────┘                         └──────────────────────┘
```

### Translation Contract

The bridge translates between Claude Code's shell-based hook contract and the sidecar's HTTP API:

```
Claude Code Hook Contract              →  Sidecar HTTP Contract
─────────────────────────────────────     ─────────────────────────
$TOOL_INPUT (env var, JSON string)     →  POST body (JSON)
stdin (JSON with tool context)         →  POST body fields
stdout (text for system reminder)      ←  Response body (dense text)
exit 0 (always, except guard)          ←  Any HTTP status (errors ignored)
exit 1 (guard only, blocks tool)       ←  HTTP 403 from /guard
```

### The 8-Hook Surface

| # | Event | Script | Endpoint | Output Tokens | Purpose |
|---|-------|--------|----------|---------------|---------|
| 1 | SessionStart | `init.sh` | POST /init | ~30 | Bootstrap sidecar, load indexes |
| 2 | UserPromptSubmit | `route.sh` | POST /route | ~150 | Routing + context injection |
| 3 | PreToolUse[Bash] | `guard.sh` | POST /guard | ~10 pass / ~50 block | Block dangerous commands (sole blocker) |
| 4 | PreToolUse[Task] | `pre-task.sh` | POST /route | ~100 | Symbol context for dispatched task |
| 5 | PostToolUse[Write\|Edit] | `record.sh` | POST /record | 0 (silent) | Feed file changes to SONA trajectory |
| 6 | PostToolUse[Read\|Grep\|Glob] | `record.sh` | POST /record | 0 (silent) | Feed file access to learning graph |
| 7 | PostToolUse[Task] | `post-task.sh` | POST /learn | ~50 | Record trajectory, compute reward |
| 8 | Stop | `shutdown.sh` | POST /shutdown | ~30 | Persist SONA state, flush trajectories |

**Per-agent overhead:** ~400 tokens output, ~40ms latency.
**Current system:** ~900 tokens output, ~7,500ms latency.

### ADR-1 Scope: 2 Load-Bearing Hooks

For the initial delivery (per F17), only hooks **#4** and **#7** ship — `pre-task.sh` and `post-task.sh`. These prove the core hypothesis: native semantic routing + SONA learning improves agent outcomes. The remaining 6 hooks are additive and ship in later phases.

---

## Implementation

### Hook Scripts

**`pre-task.sh`** (~25 lines)

```bash
#!/bin/bash
# PreToolUse[^Task$] — get routing recommendation from sidecar
# Reads hook input from stdin, forwards to sidecar, echoes response

INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"

RESULT=$(echo "$INPUT" | curl -s --max-time 2 \
  -H "Content-Type: application/json" \
  -d @- \
  "http://localhost:${PORT}/route" 2>/dev/null)

if [ $? -eq 0 ] && [ -n "$RESULT" ]; then
  echo "$RESULT"
fi
# If sidecar is down: no output, Claude routes normally (K33 Level 0)
```

**`post-task.sh`** (~25 lines)

```bash
#!/bin/bash
# PostToolUse[^Task$] — report outcome to sidecar for SONA learning

INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"

curl -s --max-time 2 \
  -H "Content-Type: application/json" \
  -d "$INPUT" \
  "http://localhost:${PORT}/learn" 2>/dev/null || true

# Fire and forget — learning failures never block Claude
```

**`guard.sh`** (~20 lines, Phase 2) — the sole blocking hook

The sidecar's `/guard` endpoint delegates to `ThreatDetectionService` from `@claude-flow/aidefence` (468 LOC, 25 regex patterns). The detection pipeline runs NFKC unicode normalization, zero-width character removal, and contextual confidence adjustment (multi-indicator boost, short-input penalty, position boost). PII scanning (6 patterns: email, SSN, CC, API keys, GitHub tokens, passwords) runs on both inputs and outputs. See `adr-reviews/forgotten-features-aidefence.md` for the full capability audit.

```bash
#!/bin/bash
# PreToolUse[^Bash$] — block dangerous commands
# This is the ONLY hook that may exit nonzero

INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"

RESULT=$(echo "$INPUT" | curl -s --max-time 1 \
  -H "Content-Type: application/json" \
  -d @- \
  "http://localhost:${PORT}/guard" 2>/dev/null)

if [ $? -eq 0 ] && echo "$RESULT" | grep -q '"block":true'; then
  echo "$RESULT"
  exit 1  # Block the command
fi
# Sidecar down or no block → allow (fail-open)
```

**`record.sh`** (~15 lines, Phase 2) — silent observer

```bash
#!/bin/bash
# PostToolUse[Write|Edit|Read|Grep|Glob] — silent file access recording
INPUT=$(cat)
PORT="${HARNESS_PORT:-7420}"
curl -s --max-time 1 \
  -H "Content-Type: application/json" \
  -d "$INPUT" \
  "http://localhost:${PORT}/record" >/dev/null 2>&1
# Completely silent — no stdout, no tokens consumed
```

### hooks.json Configuration (ADR-1 Scope)

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "^Task$",
        "type": "command",
        "command": "$HARNESS_DIR/hooks/pre-task.sh",
        "timeout": 2000
      }
    ],
    "PostToolUse": [
      {
        "matcher": "^Task$",
        "type": "command",
        "command": "$HARNESS_DIR/hooks/post-task.sh",
        "timeout": 2000
      }
    ]
  }
}
```

### Output Format: Dense Directives (per B5)

The sidecar produces dense `[TAG] key=value` text that hooks relay to stdout. Claude consumes this as a system reminder.

**Pre-task routing response (~150 tokens):**

```
[HARNESS v1]
[ROUTE] model=sonnet confidence=0.92 basis=embedding
[SYMBOLS] auth.ts: 47 exports, 12 consumed by middleware.ts
[DEPS] auth.ts → jwt-utils.ts (import), → user-model.ts (type)
[HISTORY] similar=5 succeeded=4 avg_time=2.1min last_failure=wrong_agent
```

**Contrast with current output (~300 tokens, decorative):**

```
┌─ Task Registered ────────────────────────┐
│ Task ID: task_abc123                     │
│ Description: refactor auth module        │
│ Complexity: MEDIUM                       │
│ Est. Duration: 5m                        │
└──────────────────────────────────────────┘
[TASK_MODEL_RECOMMENDATION] Use model="sonnet" for this task
[AGENT_BOOSTER_AVAILABLE] context_loaded=true
```

**Format rules:**
- `[HARNESS v1]` header on every response (version detection, format evolution)
- One `[TAG]` per line, key=value pairs space-separated
- Total output per hook ≤200 tokens (enforced by sidecar, not bridge)
- `record.sh` produces zero output (silent observer)

### Token Budget Allocation (per H24)

Per the 1,000-token ceiling, hook output per agent lifecycle:

| Hook | Tokens | Fires | Subtotal |
|------|--------|-------|----------|
| route (UserPromptSubmit) | ≤150 | 1 | 150 |
| pre-task (PreToolUse[Task]) | ≤100 | 1 | 100 |
| guard (PreToolUse[Bash]) | ≤10 pass / ≤50 block | 1-3 | 10-150 |
| record (PostToolUse[Edit/Read]) | 0 | 5-15 | 0 |
| post-task (PostToolUse[Task]) | ≤50 | 1 | 50 |
| init / shutdown | ≤30 each | 1 each | 60 |
| **Total** | | | **370-510** |

Well under the 1,000-token ceiling. Remaining budget (~500 tokens) reserved for edge cases.

---

## What Gets Eliminated

| File | Lines | Replaced By |
|------|-------|-------------|
| `hooks.ts` (CLI dispatch, 17 subcommands) | 4,529 | 6 HTTP endpoints in sidecar |
| `learning-service.mjs` (per-call HNSW+ONNX) | 1,144 | In-memory `@ruvector/core` in sidecar |
| `statusline.cjs` (status rendering) | 742 | `/stats` endpoint |
| `hook-handler.cjs` (event dispatch) | 229 | `pre-task.sh` + `post-task.sh` |
| `swarm-hooks.sh` (consensus) | 761 | Deferred (G22) |
| `workers/index.ts` (background types) | 2,075 | Worker daemon in sidecar |
| `reasoningbank/index.ts` (patterns) | 1,090 | `@ruvector/sona` ReasoningBank |
| `swarm/index.ts` (coordination) | 901 | Deferred (G22) |
| Remaining helpers + configs | ~22,372 | Absorbed by sidecar or dropped |
| **Total eliminated** | **33,843** | **~60 LOC + sidecar (~900 LOC)** |

### What's Kept

| Component | Lines | Reason |
|-----------|-------|--------|
| `intelligence.cjs` (PageRank memory) | 916 (full) / 197 (stub) | K33 Level 1 fallback when sidecar is down — the 916-line version with genuine PageRank is the one kept |
| Ruvector-specific hooks (`post-rust-edit.sh`, etc.) | ~500 | Project-specific dev tools, not harness |
| Claude Code hook protocol | — | Unchanged; bridge is a conformist consumer |

### Architectural Note: The Swarm-Gate Was Half-Built

The research uncovered a partially-implemented enforcement system (per B-answers cross-cutting finding): `format-routing-directive.sh` (50 LOC) is a real formatter that outputs `[SWARM REQUIRED]`/`[SWARM RECOMMENDED]`/`[ROUTING DIRECTIVE]` markers based on enforcement tiers — but its input source (`swarm-gate` CLI subcommand) was never built, and its caller (`route-wrapper.sh`) suppresses all output to `/dev/null`. The harness's `[HARNESS v1]` format effectively completes this design that was started but abandoned.

### Evolution Path: Shell → Compiled Client

The ADR-1 scope uses shell scripts + curl for simplicity. Per B6 research, the intended evolution is a compiled `harness-client` binary (as shown in the research's proposed `hooks.json`: `"command": "harness-client init"`). The shell+curl approach ships first because it has zero build dependencies; the compiled binary is the planned Phase 2 replacement once the protocol stabilizes.

---

## Deployment Strategy (per F18, F19)

The 33K lines are **not deleted initially.** The harness hooks install alongside existing hooks.

```
Phase 1: Shadow mode
  - Both old and new hooks fire
  - Old hooks drive Claude behavior
  - New hooks record decisions to harness.db for comparison
  - Duration: until 148-session replay validates ≥60% routing accuracy

Phase 2: Primary mode
  - New hooks drive Claude behavior
  - Old hooks remain but output suppressed
  - A/B: 50% sessions new, 50% old
  - Duration: until H25 metrics confirm improvement

Phase 3: Cutover
  - Old hook configs removed from settings.json
  - Old files archived (not deleted)
  - intelligence.cjs retained as degradation fallback
```

---

## Consequences

### Positive

- **~375× latency reduction.** From ~7,500ms (15 × 500ms npx) to ~40ms (8 × 5ms HTTP) per agent lifecycle.
- **~550× code reduction.** From 33,843 lines to ~60 LOC shell scripts (ADR-1 scope). Sidecar endpoints handle all logic.
- **Closed learning loop.** `post-task.sh` records real trajectories with continuous quality scores, replacing the broken stub. SONA receives data for the first time.
- **2× token efficiency.** From ~900 tokens (decorative tables) to ~400 tokens (dense directives) with more actionable information.
- **Single source of truth.** One sidecar serves dense text to hooks (automatic) and structured JSON to MCP (interactive). The inconsistency between `[TASK_MODEL_RECOMMENDATION]` in `hooks.ts:1556` and local stubs in `hook-handler.cjs` disappears.

### Negative

- **Sidecar dependency.** If sidecar isn't running, hooks produce no output. Mitigated: K33 Level 0 means Claude operates unaugmented — the status quo.
- **curl dependency.** Scripts require curl. Available on all major platforms; fallback via Node.js one-liner if missing.
- **Reduced ADR-1 hook surface.** 2 hooks initially vs 8 identified in B6. Edit tracking, search recording, and bash guarding are deferred.

### Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| Hook timeout too aggressive (2s) | Medium | Sidecar responds in <50ms when healthy; 2s covers wake-from-sleep |
| Dense output confuses Claude | Low | Format validated against existing `[TASK_MODEL_RECOMMENDATION]` pattern; tested via 148-session replay |
| Parallel hooks cause double-counting | Medium | New hooks write to `harness.db`; old hooks write to their own state files. No shared state |
| Prompt injection via hook output | Low | Sidecar runs localhost-only, no external network access |
| Token budget creep | Medium | Sidecar enforces 200-token-per-hook ceiling server-side with priority-ordered drop semantics (per D12) |

---

## Alternatives Considered

### 1. Refactor Existing 33K Lines

Incrementally fix the current infrastructure rather than replacing it.

**Rejected because:** The fundamental architecture is wrong (per-call process spawning). The learning loop disconnection is architectural — hooks call CLI dispatch which never reaches NativeAccelerator. No amount of refactoring bridges that gap without changing the integration model.

### 2. MCP Tools Instead of Hooks

Use MCP tool invocations that Claude calls explicitly.

**Rejected because:** MCP tools require Claude to decide to call them (opt-in). Hooks fire automatically (opt-out via failure). The harness must observe all Task executions, not just ones Claude remembers to instrument. Per M37: "Task tool is the correct execution primitive."

### 3. Node.js Hook Scripts

Write the bridge in Node.js instead of bash.

**Rejected because:** Node.js scripts pay ~200ms startup overhead (V8 initialization) vs curl's ~5ms. Shell + curl is universally available with zero npm dependencies. The research explicitly proposes a compiled `harness-client` binary as the evolution path (see "Evolution Path" section above) — not Node.js scripts.

### 4. WebSocket Persistent Connection

Establish a persistent WebSocket from hooks to sidecar.

**Rejected because:** Shell scripts can't maintain WebSocket connections. The hook bridge is stateless by design. HTTP with OS-level `Connection: keep-alive` provides adequate connection reuse.

### 5. All 8 Hooks in ADR-1

Ship the full hook surface immediately.

**Rejected for ADR-1 scope because:** Only 2 hooks are load-bearing for proving the core hypothesis. Each additional hook adds debugging surface. Per F17: ADR-1 ships the minimum viable harness.

---

## Verification

### Tier 1: Offline Replay (per F19)

Replay 148 existing sessions through the hook bridge:
- Verify `pre-task.sh` produces valid `[TAG]` output for every Task invocation
- Verify `post-task.sh` records a trajectory for every completed task
- Verify total token output stays under 1,000 per turn

### Tier 2: Shadow Mode

Run hook bridge alongside existing hooks for 1 week:
- Compare routing recommendations (embedding-based vs keyword-based)
- Measure latency: HTTP vs npx spawn
- Verify zero Claude-visible regressions

### Tier 3: A/B Testing

Split sessions 50/50:
- Measure task success rate with harness routing vs without
- Measure learning loop effectiveness (does divergence decrease over time?)
- Measure token overhead (confirm <400 tokens vs current ~900)

### Acceptance Criteria

- All hooks exit 0 when sidecar is unreachable (fail-open)
- `pre-task.sh` responds in <50ms when sidecar is running
- Total hook output per agent lifecycle <500 tokens
- `post-task.sh` records trajectories with continuous quality scores (not boolean)
- Token output per hook never exceeds 200 tokens (sidecar-enforced)

---

## References

| Source | Location | Relevance |
|--------|----------|-----------|
| hooks.ts | `claude-flow/v3/@claude-flow/cli/src/commands/hooks.ts` (4,529 LOC) | CLI dispatch being replaced |
| TASK_MODEL_RECOMMENDATION | `hooks.ts:1556`, `hooks-tools.ts:1047` | Current routing tag generation |
| Hook settings | `claude-flow/.claude/settings copy.json:109-173` | Current hook command configurations |
| guidance-hook.sh | `claude-flow/.claude/helpers/guidance-hook.sh` (13 LOC) | Current npx invocation pattern |
| learning-service.mjs | `claude-flow/.claude/helpers/learning-service.mjs` (1,144 LOC) | Per-call HNSW/ONNX being replaced |
| hook-handler.cjs | `claude-flow/.claude/helpers/hook-handler.cjs` (229 LOC) | Current event dispatch hub |
| statusline.cjs | `claude-flow/.claude/helpers/statusline.cjs` (742 LOC) | Status rendering being replaced |
| intelligence.cjs | `claude-flow/.claude/helpers/intelligence.cjs` (916 LOC full / 197 LOC stub) | Kept as degradation fallback (the 916-line version with genuine PageRank) |
| Research questions | B4, B5, B6, F18 | Primary research inputs |
| DDD Bounded Context Map | `adr-drafts/DDD-bounded-context-map.md` | Hook Bridge context definition |
