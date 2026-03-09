# GitHub Setup Plan — Agent Harness MVP

> **For next session.** This file captures everything needed to set up GitHub project management.
> Once complete, `implementation/PLAN.md` is replaced by GitHub Issues + Milestones.

## 1. Create Remote Repository

```bash
gh repo create agent-harness-mvp --private --source=. --push
```

## 2. Create Labels

```bash
# ADR labels (blue)
for i in 001 002 003 004 005 006 007 008 009 010; do
  gh label create "adr-$i" --color 0075ca --description "ADR-$i scope"
done

# Phase labels (green shades)
gh label create "phase-1" --color 0e8a16 --description "Phase 1: Core Learning Loop"
gh label create "phase-2" --color 2ea043 --description "Phase 2: Code-Aware Routing"
gh label create "phase-3" --color 56d364 --description "Phase 3: Hardening & Optimization"
gh label create "phase-4-deferred" --color c5def5 --description "Phase 4: Swarm (deferred per ADR-010)"

# Type labels (yellow/orange)
gh label create "part" --color fbca04 --description "Implementation Part (from PLAN.md)"
gh label create "decision" --color e4e669 --description "Implementation decision record"
gh label create "bug" --color d73a4a --description "Something isn't working"
gh label create "blocked" --color b60205 --description "Cannot proceed"

# Review point labels (purple)
gh label create "rp1" --color 6f42c1 --description "Review Point 1: Route end-to-end"
gh label create "rp2" --color 8b5cf6 --description "Review Point 2: Learn from outcome"
gh label create "rp3" --color a78bfa --description "Review Point 3: Cold-start and replay"
```

## 3. Create Milestones

```bash
gh api repos/{owner}/{repo}/milestones -f title="RP1: Route a task end-to-end" \
  -f description="$(cat <<'EOF'
Shell hook fires → /route → real router picks model → token-budgeted prompt enrichment → dense [TAG] output.

### Checklist
- [ ] pre-task.sh → sidecar → real router → [TAG] output (not fallback, confidence > 0.3)
- [ ] Token budget enforced: inject >1000 tokens, verify truncation
- [ ] Sidecar unreachable: hook exits 0, no output
- [ ] hooks.json valid and loaded by Claude Code

### Required Parts
001.3, 002.1, 002.5, 002.6, 004.1, 004.4, 005.1
EOF
)"

gh api repos/{owner}/{repo}/milestones -f title="RP2: Learn from an outcome" \
  -f description="$(cat <<'EOF'
Post-task hook → /learn → quality score → trajectory in SONA → divergence tracked → circuit breakers protect pipeline.

### Checklist
- [ ] post-task.sh → /learn → trajectory in sona_trajectories
- [ ] Quality scores vary across outcome types
- [ ] routing_divergences populated when actual ≠ recommended
- [ ] 6 consecutive failures → circuit breaker opens → degraded response
- [ ] Background learning async (doesn't block /learn)

### Required Parts
RP1 + 001.4, 002.2, 003.1–003.4, 003.6, 004.2, 007.1–007.2
EOF
)"

gh api repos/{owner}/{repo}/milestones -f title="RP3: Cold-start and replay (Phase 1 Exit)" \
  -f description="$(cat <<'EOF'
ETL seeds from research.db → patterns as routing priors → replay 148 sessions → accuracy ≥60%.

### Checklist
- [ ] ETL produces valid trajectories.json from research.db
- [ ] Cold-start seeds SONA with 0.7× discounted confidence
- [ ] After seeding, /route uses learned patterns (not just keyword fallback)
- [ ] Replay test ≥60% accuracy across 148 sessions
- [ ] No regression on RP1/RP2 items

### Required Parts
RP2 + 003.5, 003.7, 004.9, 008.5–008.8
EOF
)"

gh api repos/{owner}/{repo}/milestones -f title="Phase 2 Exit: Code-Aware Routing" \
  -f description="Shadow mode ≥70% accuracy across 5+ sessions. Requires ADR-006, ADR-002 Phase 2 parts, AIDefence consolidation."

gh api repos/{owner}/{repo}/milestones -f title="Phase 3 Exit: Hardening" \
  -f description="50+ sessions stable, learned routing beats baseline by ≥10pp. Agent Booster uses real WASM. Blocks Phase 4 (swarm)."
```

## 4. Create Issues from PLAN.md Parts

Script to batch-create issues from the current PLAN.md. Each Part becomes one issue.

### Already DONE parts (create as closed)

```bash
# 001.1 - Sidecar HTTP server
gh issue create --title "001.1: Sidecar HTTP server, lifecycle, PID file" \
  --label "part,adr-001,phase-1,rp1" \
  --milestone "RP1: Route a task end-to-end" \
  --body "$(cat <<'EOF'
**ADR:** 001 Part 1
**Est. LOC:** 150
**Status:** DONE (2026-03-09)

Server.ts (150 LOC), shared/{types,config,db}.ts, 18 tests passing.
PID file lifecycle, /health, /stats, /route, /learn endpoints.

**Files:** `src/sidecar/server.ts`, `src/shared/types.ts`, `src/shared/config.ts`, `src/shared/db.ts`
EOF
)" && gh issue close $(gh issue list --label part --json number -q '.[0].number')

# 001.2 - NativeAccelerator
gh issue create --title "001.2: NativeAccelerator — compose @ruvector packages with JS fallbacks" \
  --label "part,adr-001,phase-1" \
  --body "DONE (2026-03-09): 100 LOC, 6 tests. 7/8 native packages detected." \
  && gh issue close $(gh issue list --label part --json number -q '.[0].number')

# 001.3 - Router integration
gh issue create --title "001.3: Router integration — wrap @ruvector/router" \
  --label "part,adr-001,phase-1,rp1" \
  --milestone "RP1: Route a task end-to-end" \
  --body "DONE (2026-03-09): 190 LOC, 10 tests. Native HNSW with 15 seeded intents." \
  && gh issue close $(gh issue list --label part --json number -q '.[0].number')

# 001.4 - SONA integration
gh issue create --title "001.4: SONA integration — trajectory recording, reward computation" \
  --label "part,adr-001,phase-1,rp2" \
  --milestone "RP2: Learn from an outcome" \
  --body "DONE (2026-03-09): 175 LOC, 11 tests. Native SonaEngine(384)." \
  && gh issue close $(gh issue list --label part --json number -q '.[0].number')

# 001.7, 001.8, 001.9 — also DONE, create and close similarly
```

### NOT_STARTED parts (create as open)

Generate one issue per Part from PLAN.md. Example pattern:

```bash
gh issue create --title "001.5: Pre-task hook shell script" \
  --label "part,adr-001,phase-1,rp1" \
  --milestone "RP1: Route a task end-to-end" \
  --body "$(cat <<'EOF'
**ADR:** 001 Part 5
**Est. LOC:** 30
**Dependencies:** 001.1
**Review Point:** RP1

Calls `/route`, outputs `[TAG]` format. Must exit 0 when sidecar unreachable.

### Acceptance
- [ ] Hook calls /route and outputs [TAG] format
- [ ] Exit 0 when sidecar is unreachable
EOF
)"
```

Repeat for all remaining Parts. The full list from PLAN.md:

| Issue Title | Labels | Milestone | Blocked By |
|-------------|--------|-----------|------------|
| 001.5: Pre-task hook shell script | part,adr-001,phase-1,rp1 | RP1 | 001.1 |
| 001.6: Post-task hook shell script | part,adr-001,phase-1,rp2 | RP2 | 001.1 |
| 002.1: Pre-task hook — /route + [TAG] output | part,adr-002,phase-1,rp1 | RP1 | 001.1 |
| 002.2: Post-task hook — /learn fire-and-forget | part,adr-002,phase-1,rp2 | RP2 | 001.1 |
| 002.5: hooks.json matcher patterns + timeout | part,adr-002,phase-1,rp1 | RP1 | — |
| 002.6: Dense output formatter | part,adr-002,phase-1,rp1 | RP1 | — |
| 002.7: Token budget integration | part,adr-002,phase-1 | RP1 | 005.1 |
| 003.1: Trajectory endpoint handler (/learn) | part,adr-003,phase-1,rp2 | RP2 | 001.1 |
| 003.2: Quality score computation | part,adr-003,phase-1,rp2 | RP2 | — |
| 003.3: SONA integration — native endTrajectory | part,adr-003,phase-1,rp2 | RP2 | 001.4 |
| 003.4: Background learning cycle — K-means++ | part,adr-003,phase-1,rp2 | RP2 | 003.3 |
| 003.5: Cold-start seeding from research.db | part,adr-003,phase-1,rp3 | RP3 | 001.1, 008.5 |
| 003.6: harness.db learning tables DDL | part,adr-003,phase-1,rp2 | RP2 | 001.1 |
| 003.7: Router-pattern registration | part,adr-003,phase-1,rp3 | RP3 | 003.4, 001.3 |
| 004.1: Advisory routing endpoint (/route) | part,adr-004,phase-1,rp1 | RP1 | 001.3 |
| 004.2: Divergence tracking | part,adr-004,phase-1,rp2 | RP2 | 001.8 |
| 004.3: Prompt budget assembly | part,adr-004,phase-1 | RP1 | 005.1 |
| 004.4: Token estimation (4-chars/token) | part,adr-004,phase-1,rp1 | RP1 | — |
| 004.5: Drift detection — canary | part,adr-004,phase-1 | — | 004.3 |
| 004.6: In-flight registry | part,adr-004,phase-1 | — | 001.1 |
| 004.7: Hook event dedup | part,adr-004,phase-1 | — | 001.1 |
| 004.8: DB write dedup | part,adr-004,phase-1 | — | 001.1 |
| 004.9: Routing prior updates | part,adr-004,phase-1,rp3 | RP3 | 004.2, 003.7 |
| 005.1: Token ceiling enforcement | part,adr-005,phase-1,rp1 | RP1 | — |
| 005.2: Injection budget breakdown | part,adr-005,phase-1 | — | 005.1 |
| 005.3: CLAUDE.md pruning tracker | part,adr-005,phase-1 | — | — |
| 005.4: Metrics collection (10 core) | part,adr-005,phase-1 | — | 001.8 |
| 005.5: Metrics integrity | part,adr-005,phase-1 | — | 005.4 |
| 005.6: Memory profiler | part,adr-005,phase-1 | — | 001.1 |
| 005.7: Auto-sleep handler | part,adr-005,phase-1 | — | 001.1 |
| 005.8: Memory ceiling enforcement (LRU 200MB) | part,adr-005,phase-1 | — | 005.6 |
| 005.9: Metrics CLI | part,adr-005,phase-1 | — | 005.4 |
| 005.10: harness_metrics table DDL | part,adr-005,phase-1 | — | 001.1 |
| 007.1: Health manager — component state | part,adr-007,phase-1,rp2 | RP2 | 001.7 |
| 007.2: Per-component circuit breakers | part,adr-007,phase-1,rp2 | RP2 | 007.1 |
| 007.3: Accuracy-gated routing breaker | part,adr-007,phase-1 | — | 004.2 |
| 007.4: Mock embedding detection | part,adr-007,phase-1 | — | 001.2 |
| 007.5: Session trajectory buffer | part,adr-007,phase-1 | — | 003.1 |
| 007.6: Degradation events logger | part,adr-007,phase-1 | — | 007.1 |
| 007.7: Shared sidecar PID file | part,adr-007,phase-1 | — | 001.1 |
| 007.8: Session isolation — QUARANTINE | part,adr-007,phase-1 | — | 001.8 |
| 007.9: Workflow separation — embedding prefix | part,adr-007,phase-1 | — | 001.3 |
| 008.5: ETL extract from research.db | part,adr-008,phase-1,rp3 | RP3 | — |
| 008.6: ETL transform — agent-type labeling | part,adr-008,phase-1,rp3 | RP3 | 008.5 |
| 008.7: ETL load — seed SONA on startup | part,adr-008,phase-1,rp3 | RP3 | 001.4, 008.6 |
| 008.8: Offline replay test (148 sessions, ≥60%) | part,adr-008,phase-1,rp3 | RP3 | All Phase 1 |

## 5. GitHub Actions CI

Create `.github/workflows/ci.yml`:

```yaml
name: CI
on:
  push:
    branches: [main, pivot/single-agent-first]
  pull_request:
    branches: [main]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'
      - run: npm ci
      - run: npm run build
      - run: npm test
      - run: npm run lint
```

## 6. Issue Templates

Create `.github/ISSUE_TEMPLATE/part.yml`:

```yaml
name: Implementation Part
description: A work item from the ADR implementation plan
labels: ["part"]
body:
  - type: input
    id: part-id
    attributes:
      label: Part ID
      placeholder: "001.5"
    validations:
      required: true
  - type: dropdown
    id: adr
    attributes:
      label: ADR
      options: ["001", "002", "003", "004", "005", "006", "007", "008"]
    validations:
      required: true
  - type: input
    id: est-loc
    attributes:
      label: Estimated LOC
      placeholder: "100"
  - type: textarea
    id: description
    attributes:
      label: Description
      description: What this Part implements
    validations:
      required: true
  - type: textarea
    id: dependencies
    attributes:
      label: Dependencies
      description: Which Parts must be DONE first
  - type: textarea
    id: acceptance
    attributes:
      label: Acceptance Criteria
      description: Tests and conditions for DONE
```

Create `.github/ISSUE_TEMPLATE/decision.yml`:

```yaml
name: Implementation Decision
description: Record a decision made during implementation
labels: ["decision"]
body:
  - type: textarea
    id: context
    attributes:
      label: Context
      description: What situation led to this decision
    validations:
      required: true
  - type: textarea
    id: decision
    attributes:
      label: Decision
      description: What we decided and why
    validations:
      required: true
  - type: textarea
    id: consequences
    attributes:
      label: Consequences
      description: What changes as a result
```

## 7. Post-Setup Cleanup

After all issues are created and milestones set:

1. Update CLAUDE.md to reference GitHub Issues instead of PLAN.md:
   ```
   ## Progress Tracking
   - Issues: `gh issue list --label phase-1`
   - Next milestone: `gh issue list --milestone "RP1: Route a task end-to-end"`
   - Blocked items: `gh issue list --label blocked`
   ```

2. Delete `implementation/PLAN.md` (replaced by Issues)

3. Delete `implementation/` directory (empty after PLAN.md removal)

## 8. Dependency Tracking

Use issue cross-references for dependencies:

```
Blocked by #5 (001.1: Sidecar HTTP server)
```

GitHub renders these as linked references. When #5 closes, the dependent issue shows it's unblocked.

For the critical path, pin a "Phase 1 Critical Path" issue that lists the dependency chain:

```markdown
## Critical Path to RP1
- [x] #1 001.1: Sidecar server
- [x] #2 001.2: NativeAccelerator
- [x] #3 001.3: Router integration
- [ ] #8 002.1: Pre-task hook
- [ ] #9 002.5: hooks.json config
- [ ] #10 002.6: Dense formatter
- [ ] #15 004.1: /route endpoint
- [ ] #18 004.4: Token estimation
- [ ] #22 005.1: Token ceiling
```
