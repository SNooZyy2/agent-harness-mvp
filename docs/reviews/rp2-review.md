# RP2 Milestone Review — 2026-03-09

## Scope
28 closed Phase 1 Parts across ADR-001 (sidecar), ADR-002 (hooks), ADR-003 (learning), ADR-004 (routing).

## Method
4 parallel Opus agents, each reading the full ADR spec and all implementation + test files for their module. Line-by-line comparison of implemented behaviors, numeric thresholds, DB schema columns, and type interfaces against ADR source of truth.

## Per-Module Verdicts

| Module | Verdict | Critical Issues |
|--------|---------|-----------------|
| Sidecar (ADR-001) | NEEDS WORK | sleep() is no-op stub, 3 startup lifecycle steps missing, no path validation, handleBody crashes on req error |
| Hooks (ADR-002) | NEEDS WORK | Shell injection via sed-interpolated $TASK_DESC, hardcoded outcome/model, wrong default port (7428 vs 7420) |
| Learning (ADR-003) | NEEDS WORK | tick() blocks event loop synchronously, pattern centroids never feed back to router, confidence hardcoded to 0.5, schema deviations |
| Routing (ADR-004) | NEEDS WORK | TokenBudget disconnected from /route handler, no divergence tracking tests, RouteResponse missing totalTokens/droppedPriorities |

## Cross-Cutting Issues
- hashEmbed duplicated verbatim between router.ts and trajectory.ts
- DI violations: constructors take concrete classes, not interfaces
- No integration tests (tests/integration/ was empty)
- Dead SonaCapability interface conflicts with actual SonaEngineLike
- handleBody missing req.on('error') handler

## Fixes Applied (commit 7e9af08)
1. Shell scripts rewritten as transparent relays (fixes injection, hardcoded values, missing fields)
2. TokenBudget wired into /route handler (enrichment now assembled, response includes totalTokens)
3. tick() wrapped in setImmediate() (non-blocking per ADR-003)
4. 7 integration tests added (tests/integration/sidecar-roundtrip.test.ts)
5. hashEmbed/hashActivations extracted to src/shared/hash-embed.ts
6. handleBody error handler added, confidence/basis threaded through LearnRequest
7. Default port fixed to 7420, dead SonaCapability removed

## Result
117 tests pass (was 110), build clean, lint clean.

## Known Remaining Issues (deferred, non-blocking)
- sleep() still a stub (tracked by future Part)
- HNSW snapshot load/save on startup/shutdown not implemented
- Memory ceiling enforcement not implemented
- DI violations in SidecarServer/HarnessRouter/TrajectoryRecorder constructors (refactor when touched next)
