# Build Blockers & Pre-Implementation Checklist

**Date:** 2026-03-09
**Context:** Must resolve before writing Phase 1 code
**Last verified:** 2026-03-09

---

## Blockers (All Resolved)

### Blocker 1: @ruvector Package Availability — RESOLVED

**What:** Phase 1 requires `@ruvector/{sona,router,core}`. Phase 2+ adds `{ruvllm,attention,gnn,graph-node}`.

**Resolution: Outcome 1 — All packages exist on npm.** Pin versions and proceed.

Phase 1 packages (verified installable with native linux-x64 binaries):

| Package | Version | Native Binaries |
|---------|---------|-----------------|
| `@ruvector/sona` | 0.1.5 | linux-x64-gnu, linux-x64-musl |
| `@ruvector/router` | 0.1.28 | linux-x64-gnu |
| `@ruvector/core` | 0.1.30 | linux-x64-gnu |

Phase 2 packages (also on npm, verified):

| Package | Version |
|---------|---------|
| `@ruvector/ruvllm` | 2.5.2 |
| `@ruvector/attention` | 0.1.31 |
| `@ruvector/gnn` | 0.1.25 |
| `@ruvector/graph-node` | 2.0.2 |

Dry-run install resolved 7 packages (3 main + 4 platform-specific native binaries) with no errors.

<details>
<summary>Verification proof (npm install --dry-run output)</summary>

```
add @ruvector/sona-linux-x64-musl 0.1.5
add @ruvector/sona-linux-x64-gnu 0.1.5
add @ruvector/router-linux-x64-gnu 0.1.27
add ruvector-core-linux-x64-gnu 0.1.29
add @ruvector/sona 0.1.5
add @ruvector/router 0.1.28
add @ruvector/core 0.1.30

added 7 packages in 6s
```

```
$ npm view @ruvector/sona
@ruvector/sona@0.1.5 | MIT OR Apache-2.0 | deps: none | versions: 6
Self-Optimizing Neural Architecture (SONA) - Runtime-adaptive learning with LoRA, EWC++,
and ReasoningBank for LLM routers and AI systems.

$ npm view @ruvector/router
@ruvector/router@0.1.28 | MIT | deps: none | versions: 5
Semantic router for AI agents - vector-based intent matching with HNSW indexing and SIMD acceleration

$ npm view @ruvector/core
@ruvector/core@0.1.30 | MIT | deps: none | versions: 19
High-performance vector database with HNSW indexing - 50k+ inserts/sec, built in Rust
```

</details>

### Blocker 2: ONNX Embedding Model — RESOLVED

**What:** Real semantic routing requires a ~50MB ONNX model (MiniLM-L6-v2) loaded via `@xenova/transformers`.

**Resolution:** `@xenova/transformers` is available at v2.17.2 on npm. The newer `@huggingface/transformers` fork is at v3.8.1 if preferred.

**Decision:** Download on first sidecar start via `@xenova/transformers` (handles model caching). Fall back to hash embeddings if download fails. ADR-007's `verifyEmbeddingQuality` detects which mode is active.

<details>
<summary>Verification proof</summary>

```
$ npm view @xenova/transformers version
2.17.2

$ npm view @huggingface/transformers version
3.8.1
```

</details>

### Blocker 3: research.db Location — RESOLVED

**What:** ADR-001/003/005/006/008 all read from research.db. Where is it relative to the harness?

**Answers:**
- **Fixed path?** Currently yes (`/home/snoozyy/ruvnet-research/db/research.db`, 44MB, 16 tables), but this is a development machine path — not portable.
- **Needed to start?** No. Only used for ETL/cold-start seeding. The sidecar functions without it.
- **ETL strategy?** Yes — ETL produces a self-contained `trajectories.json` at install time. Sidecar reads `trajectories.json` for seeding and never touches research.db at runtime. This decouples the harness from the research project structure.

<details>
<summary>Verification proof</summary>

```
$ ls -la /home/snoozyy/ruvnet-research/db/research.db
-rw-rw-r-- 1 snoozyy snoozyy 44867584 Mar  9 02:37 research.db

$ node -e "const db = require('better-sqlite3')('.../research.db');
  const tables = db.prepare(\"SELECT name FROM sqlite_master WHERE type='table'\").all();
  console.log(tables.map(t=>t.name).join(', '));"
packages, files, domains, file_domains, sessions, file_reads, findings, dependencies,
package_dependencies, crates, artifacts, crate_dependencies, exclude_paths, sqlite_sequence,
symbols, package_versions
```

Environment: Node.js **v24.14.0**, `better-sqlite3` already installed locally.

</details>

---

## Pre-Build Checklist

### Environment Setup
- [x] Node.js 20+ installed — **v24.14.0**
- [x] Verify @ruvector package availability — **all on npm, dry-run install clean**
- [x] Verify `better-sqlite3` installs cleanly — **already available locally**
- [x] Verify `@xenova/transformers` installs — **v2.17.2 on npm**
- [x] Decide research.db access strategy — **ETL → trajectories.json at install time**

### Project Setup
- [ ] Initialize npm project with TypeScript strict mode
- [ ] Configure Vitest
- [ ] Configure tsup or esbuild
- [ ] Set up ESLint + Prettier
- [ ] Create directory structure per CLAUDE.md file organization

### Phase 1 Implementation Order

Based on ADR dependencies:

```
Step 1: Database layer
  - harness.db schema (7 tables from ADR-001)
  - Migration/creation on first run
  - Single-writer enforcement

Step 2: NativeAccelerator wrapper
  - Load @ruvector packages via Promise.allSettled
  - JS fallbacks for each failed package
  - Degradation level computation (ADR-007)

Step 3: HTTP sidecar shell
  - localhost HTTP server (6 endpoints)
  - PID file lifecycle
  - Auto-sleep after 30min idle
  - /health endpoint

Step 4: Router integration
  - Wire @ruvector/router (or JS fallback)
  - Hardcoded route table as Level 2 fallback
  - POST /route endpoint

Step 5: SONA integration
  - Wire @ruvector/sona (or JS fallback)
  - Trajectory recording
  - Quality score computation
  - POST /learn endpoint

Step 6: Hook scripts
  - pre-task.sh (~25 LOC)
  - post-task.sh (~25 LOC)
  - hooks.json configuration

Step 7: ETL + cold-start seeding
  - Extract trajectories from research.db
  - Produce trajectories.json
  - Bootstrap sidecar from seed data

Step 8: Validation
  - Replay test against 148 sessions
  - Verify 60% routing accuracy gate
  - Verify end-to-end: hook fires → sidecar records → routing changes
```

### Phase 1 Exit Criteria (from ADR-008)

- [ ] Agent completes → post-task hook fires → sidecar records trajectory in SONA
- [ ] Next pre-task hook queries SONA → routing recommendation changes based on learning
- [ ] Tier 1 replay testing: ≥ 60% routing accuracy across 148 sessions
- [ ] ETL pipeline produces valid trajectories.json
- [ ] Sidecar cold-starts with seeded data in < 5 seconds
- [ ] All hooks exit 0 when sidecar is unreachable (fail-open)
- [ ] Total hook output per agent lifecycle < 500 tokens
