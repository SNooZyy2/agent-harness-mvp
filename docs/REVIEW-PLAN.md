# Review Plan — Agent Harness MVP

This document defines when code reviews happen, what they check, and how the workflow enforces them. Reviews are gate-based (triggered by milestones), not time-based.

## Workflow: Branch-per-RP, PR to Main

All work happens on feature branches. Main is protected — code reaches main only through reviewed PRs.

### Branch naming

```
rp3/cold-start-and-replay     # RP-scoped branch (preferred — groups related Parts)
part/003.5-cold-start-seeding  # Single-Part branch (use when a Part is independent)
fix/review-shell-injection     # Review fix branch
```

### Flow

```
1. Create branch from main
2. Implement Parts (one commit per Part, referencing issue number)
3. Push branch, open PR when RP milestone is complete (or earlier for review)
4. PR description links to closed issues and review checklist
5. Review runs (see gates below)
6. Merge to main (squash or merge commit — preserve Part-level history)
```

### When to open a PR

| Trigger | Branch scope | PR title format |
|---------|-------------|-----------------|
| RP milestone complete | `rp{N}/description` | `RP{N}: {milestone title}` |
| Cross-cutting change (types, schema, HTTP contract) | `fix/description` | `fix: {what changed}` |
| Review fix batch | `fix/review-{date}` | `fix(review): {summary}` |

Single Parts do NOT need their own PR unless they touch shared interfaces. Group Parts into RP-scoped PRs to keep review volume manageable.

## Review Gates

### Gate 1: RP Milestone Review (mandatory)

**Trigger:** All issues in a Review Point milestone are closed.
**Scope:** All code changed since the last RP merge to main.
**Who:** Claude (4 parallel Opus agents, one per ADR module).

**Checklist — every RP review must answer:**

- [ ] **Spec compliance:** Does every module implement what its ADR specifies for the closed Parts? Check behaviors, numeric thresholds, response shapes, DB columns.
- [ ] **Integration wiring:** Do modules actually connect? Is there dead code that looks wired but isn't called? (e.g., TokenBudget existed but wasn't invoked from /route)
- [ ] **Test coverage:** Do tests verify ADR-specified thresholds (not just happy paths)? Are there integration tests crossing module boundaries?
- [ ] **Data integrity:** Do shell scripts / hooks forward the right data? Are DB writes using actual values (not hardcoded placeholders)?
- [ ] **Error handling:** Fail-open at system boundaries? No process crashes on bad input?
- [ ] **Exit criteria:** Are the RP's exit criteria met with evidence (test name + measured value)?

**Output:** PR review comment with per-module verdict (PASS / PASS WITH NOTES / NEEDS WORK). Fixes go into the same PR before merge.

### Gate 2: Phase Exit Review (mandatory)

**Trigger:** Phase exit gate evaluation (e.g., "≥60% replay accuracy" for Phase 1).
**Scope:** The entire phase — architecture, security, performance.
**Who:** Claude (dedicated review agents) + human sign-off.

**Checklist — in addition to Gate 1 items:**

- [ ] **Architecture soundness:** Is the foundation solid enough to build the next phase on?
- [ ] **Security audit:** Are there vulnerabilities that compound in later phases? (injection, path traversal, unbounded inputs)
- [ ] **Performance baseline:** Are there characteristics that won't scale? Synchronous operations that should be async?
- [ ] **Technical debt inventory:** What shortcuts were taken? Which should be fixed before Phase N+1?
- [ ] **Schema stability:** Will the DB schema support the next phase without breaking migrations?
- [ ] **Exit gate evidence:** Concrete measurements against the phase exit criteria.

**Output:** Phase exit report (committed to `docs/reviews/phase-{N}-exit.md`). Go/no-go decision for next phase.

### Gate 3: Cross-Cutting Change Review (situational)

**Trigger:** Any Part that modifies:
- `src/shared/types.ts` (public interfaces)
- `src/shared/db.ts` or DB schema
- HTTP request/response contracts
- `scripts/hooks/` (shell scripts)

**Checklist:**
- [ ] Does this change break existing consumers?
- [ ] Are all call sites updated?
- [ ] Do existing tests still pass with the new contract?

**This gate is lightweight** — it can be a self-review checklist in the commit message, not a full parallel-agent review. The point is to pause and check before changing shared surfaces.

### Skip review when:

- A Part is self-contained within one module (no shared interface changes)
- Tests cover all ADR-specified behaviors and thresholds
- Under ~200 LOC changed
- No DB schema or HTTP contract changes

## Review History

Track completed reviews for accountability:

| Date | Gate | Scope | Verdict | Commit |
|------|------|-------|---------|--------|
| 2026-03-09 | RP2 milestone | ADR-001 through ADR-004 (28 closed Parts) | NEEDS WORK → fixed | `7e9af08` |

Update this table after each review.

## PR Template

When opening an RP milestone PR, use this structure:

```markdown
## RP{N}: {Milestone Title}

### Closed Issues
- closes #{issue} — {Part title}
- closes #{issue} — {Part title}
...

### Review Gate Checklist
- [ ] Spec compliance verified against ADRs
- [ ] Integration tests prove cross-module wiring
- [ ] All ADR-specified thresholds have test assertions
- [ ] No hardcoded placeholder values in DB writes
- [ ] Error handling follows fail-open pattern
- [ ] Exit criteria met with evidence

### Exit Criteria Evidence
| Criterion | Target | Measured | Test |
|-----------|--------|----------|------|
| ... | ... | ... | ... |
```

## What Reviews Are NOT

- **Not style nitpicking.** Linting handles that.
- **Not re-reading every line.** Focus on spec compliance, integration, and data flow.
- **Not blocking on perfection.** PASS WITH NOTES is a valid outcome — note the issue, file it, move on.
- **Not a substitute for tests.** If a behavior can be caught by a test, add the test instead of relying on review to catch it next time.
