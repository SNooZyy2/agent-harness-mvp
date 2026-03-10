# CLAUDE.md — Agent Harness MVP

## Purpose

You are implementing the Agent Harness MVP, a sidecar process that makes Claude Code's single-agent orchestration learn from its own outcomes. The architecture is defined in 10 ADRs at `/home/snoozyy/agent-harness-mvp/docs/adrs-final/`. This file governs how you write code against those ADRs.

For research ground truth (what's genuine vs facade in ruvnet), see `docs/ARCHITECTURE.md`.

## Progress Tracking (GitHub Issues)

Progress is tracked via GitHub Issues and Milestones, not a local file.

```bash
# All open Phase 1 parts
gh issue list --label phase-1

# Next milestone
gh issue list --milestone "RP1: Route a task end-to-end"

# Blocked items
gh issue list --label blocked

# Critical path
gh issue view 54
```

After completing any work item, close its GitHub Issue with a comment noting: what was done, which files were created/modified, and test evidence.

## Workflow: Branches and PRs

**All work happens on feature branches. Main is protected — code reaches main only through PRs.**

- Branch per RP milestone: `rp3/cold-start-and-replay` (groups related Parts)
- Branch per Part only if independent: `part/003.5-cold-start-seeding`
- One commit per Part, referencing the issue number
- Open PR when the RP milestone's issues are all closed (or when a cross-cutting change needs review)
- See `docs/REVIEW-PLAN.md` for PR template and full workflow details

## Review Gates (MANDATORY)

Reviews happen at risk boundaries, not on a schedule. Full plan: `docs/REVIEW-PLAN.md`.

**Gate 1 — RP Milestone Review:** After closing all issues in a Review Point, run a structured review before merging the RP branch to main. Four parallel Opus agents review each ADR module against the spec. The PR cannot merge until all modules pass.

**Gate 2 — Phase Exit Review:** Before starting the next Phase, review the entire phase for architecture soundness, security, performance, and technical debt. Evidence of exit criteria must be documented in `docs/reviews/phase-{N}-exit.md`.

**Gate 3 — Cross-Cutting Change Review:** Any Part that modifies `shared/types.ts`, DB schema, HTTP contracts, or shell scripts requires a self-review checklist in the commit message confirming no breakage to existing consumers.

**IMPORTANT: When the last issue in an RP milestone is closed, STOP implementation and trigger a review.** Do not start the next RP's Parts until the review passes and the PR is merged to main. Check milestone status:
```bash
gh api repos/:owner/:repo/milestones --jq '.[] | select(.open_issues == 0 and .state == "open") | "REVIEW GATE: \(.title) — all issues closed, review required before proceeding"'
```

### Review Cycle Protocol (MANDATORY)

Reviews run in cycles until clean. **A PR cannot merge until a review cycle produces `PASS (0 issues)`.** Finding even one issue means the PR needs another cycle after fixes.

**The rule:** If the last review cycle found issues, you are NOT done. Fix the issues, then run another full review cycle. Repeat until a cycle finds nothing. Do not start new implementation work while a PR has an unresolved review cycle.

**Each review cycle gets ONE PR comment. The review results and scorecard are immutable history. Only the bug list within that comment gets edited as fixes land.** When a new cycle starts, post a new comment — don't edit the previous cycle's comment (except its bug statuses).

**Review cycle comment format (one new comment per cycle, posted via `gh pr comment`):**
```markdown
## Review Cycle N — ADR Compliance Audit
**Date**: YYYY-MM-DD
**Tests**: X/Y passing, Z% replay accuracy

### Scorecard
| ADR | PASS | WARN | FAIL | Coverage |
|-----|------|------|------|----------|
| 001 Sidecar | ... | ... | ... | ...% |

**Verdict:** NEEDS WORK (X issues, Y warnings)

### Bugs (ALL must be fixed before next cycle)
| # | Severity | ADR | Status | Issue | File:Line |
|---|----------|-----|--------|-------|-----------|
| 1 | critical | 003 | ❌ | description | src/learning/foo.ts:42 |
| 2 | high | 004 | ❌ | description | src/routing/bar.ts:99 |
| 3 | minor | 002 | ❌ | description | src/hooks/baz.ts:15 |

### Warnings (tracked as GitHub Issues)
| # | ADR | Issue Link | Description |
|---|-----|------------|-------------|
| 1 | 005 | #XX | description |
| 2 | 007 | #XX | description |

### Fix Commit: [`abc1234`](https://github.com/OWNER/REPO/commit/abc1234abcdef1234567890)
| # | Fix |
|---|-----|
| 1 | what was done for bug 1 |
| 2 | what was done for bug 2 |
```

**Severity handling:**
- **Bugs (critical, high, minor)** — ALL severities are fixed in the current cycle. No bug is deferred, regardless of severity. A cycle with any unfixed bug cannot pass.
- **Warnings** — not fixed in the review cycle, but each warning gets its own GitHub Issue, labeled with the relevant ADR label (e.g., `adr-003`) and `review-warning`. The issue title must reference the ADR and the specific concern. Example:
```bash
gh issue create --title "ADR-005 warn: memory profiler doesn't account for WASM heap" \
  --label "adr-005,review-warning" \
  --body "Found during PR #57 review cycle 3. File: src/budget/memory-profiler.ts:42. ..."
```

**Lifecycle of a cycle comment:**
1. **Review finishes** → post the comment with scorecard, verdict, bug list (all ❌), and warning issues (already created as GitHub Issues with links)
2. **Fixes land** → edit the SAME comment: update bug statuses to ✅, append the fix commit section at the bottom. Always link commit SHAs as live GitHub URLs: `[`abc1234`](https://github.com/OWNER/REPO/commit/<full-sha>)`. Never use bare SHAs.
3. **Next cycle starts** → post a NEW comment for cycle N+1. The previous cycle's comment stays as-is (immutable history with ✅ statuses).
4. **Final cycle** → the last comment has `**Verdict:** PASS (0 issues)`.

**Editing bug statuses via CLI:**
```bash
# List comment IDs on a PR
gh api repos/:owner/:repo/issues/<pr-number>/comments --jq '.[] | "\(.id): \(.body[:80])"'
# Edit the current cycle's comment to update bug statuses and add fix commit
gh api repos/:owner/:repo/issues/comments/<comment-id> -X PATCH -f body="$(cat <<'EOF'
<updated body here>
EOF
)"
```

**Before starting any work, read the FULL review comments on the current RP's PR:**
```bash
# Read the ENTIRE comments — do NOT truncate with head/tail
gh api repos/:owner/:repo/issues/<pr-number>/comments --jq '.[] | .body'
```
**IMPORTANT: Read the COMPLETE comment body. Do not use `head`, `tail`, or any truncation. Review comments can be hundreds of lines — every line matters. Agents that truncate review comments will miss bugs.**

**Cycle rules:**
1. Each cycle re-reviews ALL previous findings (verify fixes) plus the full diff (catch regressions from fixes)
2. A cycle that finds even 1 issue produces `NEEDS WORK` — no partial passes
3. Review cycles are cumulative: cycle 3 checks cycle 1 + 2 fixes plus any new issues
4. The PR description should note the current review cycle count (e.g., "Review: cycle 4 in progress")
5. There is no maximum number of cycles — quality is the only exit criterion
6. All review findings and fixes are posted as PR comments — never tracked only locally
7. **Never use markdown checkboxes (`- [ ]` / `- [x]`) in PR comments.** Use ❌ for open/unfixed issues and ✅ for verified fixes. Checkboxes are clickable in GitHub and can be toggled accidentally, corrupting review state
8. One comment per review cycle. Edit only to update bug statuses (❌→✅) and append the fix commit section. Never edit the scorecard, verdict, or review results — those are immutable history

### Automated Review Loop

To run the full review→fix→re-review loop with fresh context windows:
```bash
./scripts/review-loop.sh <pr-number>          # run until PASS
./scripts/review-loop.sh <pr-number> 5        # run up to 5 cycles
```

Each step launches a fresh Claude Code session (clean context, re-reads CLAUDE.md). The PR comments are the state machine — the script checks the last verdict to decide whether to review or fix next. No local state is carried between sessions.

## ADRs Are the Spec — Read Before You Code

| ADR | File | What It Specifies |
|-----|------|-------------------|
| 001 | `ADR-001-sidecar-process-architecture.md` | Sidecar process, HTTP server, NativeAccelerator, harness.db schema |
| 002 | `ADR-002-hook-bridge-design.md` | Shell hook scripts, dense output format, fail-open semantics |
| 003 | `ADR-003-learning-feedback-loop.md` | SONA trajectory recording, quality scoring, cold-start seeding |
| 004 | `ADR-004-model-routing-and-determinism.md` | `/route` endpoint, divergence tracking, prompt budget assembly |
| 005 | `ADR-005-token-budget-and-observability.md` | 1000-token ceiling, 10 core metrics, auto-sleep, memory limits |
| 006 | `ADR-006-symbol-index-and-code-intelligence.md` | tree-sitter parsing, incremental rebuild, symbol manifests |
| 007 | `ADR-007-resilience-and-multi-tenancy.md` | Degradation levels, circuit breakers, session isolation |
| 008 | `ADR-008-phasing-migration-convergence.md` | Phase gates, ETL pipeline, replay testing, convergence plan |
| 009 | `ADR-009-swarm-coordination-and-agent-registry.md` | **DEFERRED to Phase 4** (ADR-010). Do not implement. |
| 010 | `ADR-010-single-agent-first-pivot.md` | Single-agent-first rationale, phase restructuring |

**Before implementing any Part:** Read the relevant ADR section. Do not code from memory or summaries.

## Tech Stack

- **Language**: TypeScript (strict mode, ESM)
- **Runtime**: Node.js 20+
- **Testing**: Vitest
- **Build**: tsup
- **Package Manager**: npm

## File Layout

All code lives at project root (`/home/snoozyy/agent-harness-mvp/`):

```
src/
  sidecar/           # ADR-001: HTTP server, lifecycle, PID file
  hooks/             # ADR-002: Shell scripts and config
  learning/          # ADR-003: Trajectory recording, SONA integration
  routing/           # ADR-004: Route handler, divergence, enrichment
  budget/            # ADR-005: Token ceiling, metrics, auto-sleep
  index/             # ADR-006: Symbol index, tree-sitter (Phase 2)
  resilience/        # ADR-007: Circuit breakers, degradation, isolation
  etl/               # ADR-008: Extract, transform, load from research.db
  shared/            # Cross-cutting: types, DB access, config
tests/               # Mirrors src/ structure
  integration/       # Cross-module integration tests
scripts/
  hooks/             # Deployed hook shell scripts
docs/
  adrs-final/        # ADR specs (single-agent-first, ADR-009 deferred)
  ARCHITECTURE.md    # Research ground truth, tier tables, anti-patterns
.github/
  workflows/ci.yml   # CI pipeline
  ISSUE_TEMPLATE/    # Part and decision issue templates
```

**Rules:**
- Mirror `src/` structure in `tests/`
- One module per file, under 500 lines
- No files in the project root

## Coding Standards

### TypeScript
- Strict mode, no `any` unless wrapping external untyped code (and comment why)
- All public APIs have typed interfaces in `shared/types.ts` or co-located `.types.ts`
- Use dependency injection — constructors take interfaces, not concrete classes
- Prefer `Result<T, E>` over thrown exceptions for expected failures
- Use `readonly` for data that shouldn't mutate after construction

### Testing (TDD London School)
1. Write the failing test first — name it after the behavior, not the method
2. Mock collaborators at the boundary (inject mocks via constructor)
3. Test behavior, not implementation — tests should survive refactors
4. Integration tests use real SQLite (in-memory `:memory:` for speed)
5. Every module must have ≥1 integration test that proves cross-module wiring
6. Integration tests go in `tests/integration/` — see `sidecar-roundtrip.test.ts` for the pattern (real HTTP server, real DB, verify cross-module writes)

```bash
npm test                    # All tests
npm run test:unit           # Unit tests only
npm run test:int            # Integration tests only
npx vitest run src/sidecar  # Single module
```

### Database (harness.db)
- SQLite via better-sqlite3 (sync API, no async overhead for local DB)
- All schema changes go through migration files in `src/shared/migrations/`
- WAL mode enabled at connection time
- Atomic writes: use transactions for multi-table mutations
- Schema defined in ADR-001 (core tables). Swarm tables (ADR-009) are deferred to Phase 4.

### Error Handling
- System boundaries (HTTP endpoints, hook scripts): catch all, return error response, log to stderr
- Internal modules: let errors propagate unless the ADR specifies a fallback
- Every component has a bypass (ADR-007 F20) — if it fails, the system degrades, never blocks

### Security
- No hardcoded secrets, API keys, or credentials
- Validate file paths with the path-security pattern (ADR-001, from agentdb)
- Sidecar binds to localhost only — no external network access
- Sanitize all hook output — no prompt injection via sidecar responses

## Research Database Queries

Before building a module that overlaps with ruvnet packages, check what's genuine:

```bash
# Check genuine vs facade status
node -e "
const db = require('better-sqlite3')('/home/snoozyy/ruvnet-research/db/research.db');
const rows = db.prepare(\"SELECT f.category, f.severity, f.description FROM findings f JOIN files fi ON f.file_id = fi.id WHERE fi.relative_path LIKE '%COMPONENT%' AND f.category IN ('GENUINE','FACADE') LIMIT 10\").all();
console.log(JSON.stringify(rows, null, 2));
db.close();
"
```

**Reference, don't copy.** Rewrite cleanly with proper typing. The ruvnet source is a reference implementation, not production code.

## Implementation Order

Work follows the phase structure from ADR-008. **Do not skip ahead.**

### Phase 1 — Core Learning Loop (~2,600 LOC + tests)
1. ADR-001 Parts 1-9: Sidecar shell, HTTP server, NativeAccelerator, DB schema
2. ADR-002 Parts 1-2, 5-6: Pre/post-task hooks, config, dense formatter
3. ADR-003 Parts 1-7: Trajectory recording, SONA, cold-start
4. ADR-004 Parts 1-9: Routing endpoint, divergence, enrichment
5. ADR-005 Parts 1-10: Token budget, metrics, auto-sleep
6. ADR-007 Parts 1-9: Health manager, circuit breakers, degradation
7. ADR-008 Parts 5-8: ETL pipeline, replay testing

**Phase 1 exit gate:** Offline replay ≥60% routing accuracy.

### Phase 2 — Code-Aware Routing (~550 LOC + tests)
8. ADR-006 Parts 1-6: Symbol index, incremental rebuild, manifests
9. ADR-002 Parts 3-4, 8: Guard hook, record hook, shadow mode
10. ADR-008 AIDefence consolidation

**Phase 2 exit gate:** Shadow mode ≥70% accuracy across 5+ sessions.

### Phase 3 — Hardening & Optimization
11. Agent Booster WASM bypass
12. MoE scoring, graph-node routing
13. Worker daemon, performance benchmarking

**Phase 3 exit gate:** 50+ sessions stable, learned routing beats baseline by ≥10pp.

### Phase 4 — Swarm Coordination (DEFERRED per ADR-010)
ADR-009 scope. Blocked until Phase 3 exit criteria met.

## Pre-Implementation Checklist (Run Before Every Part)

Before writing code for any Part:

- [ ] Read the ADR section that defines this Part
- [ ] Check GitHub Issues — is the Part's dependency already closed?
- [ ] Query research.db if the Part overlaps with ruvnet components
- [ ] **Extract test specs from the ADR Part** (see below)
- [ ] Write the failing test first
- [ ] Identify which interfaces in `shared/types.ts` this Part touches

### Extracting Test Specs from ADR Parts

Every ADR Part contains implicit test specifications. Before writing code, extract these into failing tests:

1. **Behavior assertions** — each Part describes what the component does given specific inputs. Turn each behavior statement into a unit test.
2. **Numeric thresholds** — values like "≥3 clusters", "<500ms", "0.7× discount" are exact assertions. Use them literally in test expectations.
3. **Failure/edge cases** — phrases like "if X fails", "when Y is unavailable", "after simulated Ctrl+C" are negative test cases.
4. **Integration contracts** — when a Part references another ADR's output (e.g., "feeds into SONA"), write an integration test that proves the wiring.
5. **Acceptance criteria sections** — each ADR's "Verification" and "Acceptance Criteria" sections list system-level assertions. Map each to at least one test.

**Rule: No Part is started until its ADR-derived test list is written as failing tests.** The test file is the first artifact, not the implementation.

## What "Done" Means for a Part

A Part is DONE when:
1. **Every ADR-derived test passes** — unit tests for each behavior statement, threshold, and edge case extracted from the Part
2. **Integration test proves wiring** — at least one test crosses module boundaries if the Part references another ADR
3. Build succeeds (`npm run build`)
4. The Part's exit criteria from the ADR are met (with evidence — test name + measured value)
5. GitHub Issue is closed with a comment noting files and evidence
6. No lint errors (`npm run lint`)
7. **Test count is proportional to Part complexity** — a Part with 5 behavior statements and 3 thresholds should have ≥8 tests, not 1
8. **Changes are committed before moving to the next Part** — commit the related files with a message referencing the issue number (e.g., `feat(hooks): implement pre-task hook — closes #10`). Never batch multiple Parts into a single uncommitted blob. Each Part = at least one commit.
9. **Commits go to the RP feature branch, not main** — work on `rp{N}/description` branches. Main is updated only through reviewed PRs (see Review Gates above).

## What NOT To Do

- Do not create stub/facade implementations — if it's not ready, don't export it
- Do not add features not specified in the ADRs
- Do not optimize before Phase 1 exit gate passes
- Do not create documentation files unless explicitly asked
- Do not refactor working code that isn't part of the current Part
- Do not add comments explaining obvious code — only comment non-obvious decisions
- Do not inflate metrics or performance claims in code comments
- **Do not use subagents to read or summarize ADRs** — ADRs are ground truth specs; summaries risk omitting critical details. Always read ADR files directly with the Read tool. Plan work to fit within a single context window.
