# ADR-006: Symbol Index & Code Intelligence

**Status:** Proposed
**Date:** 2026-03-08
**Deciders:** Engineering
**Related:** ADR-001 (Sidecar Architecture), ADR-004 (Prompt Budget — D12), ADR-005 (Token Budget — H24)
**Derived from:** Questions I27, I28, I29
**Revises:** E16 (symbol placement — symbols stay in research.db, not harness.db)

---

## Context

The harness needs to inject symbol-level code intelligence into agent prompts: "this file contains class `SonaEngine` with methods `record()`, `score()`, `consolidate()`." Without it, agents navigate code by filename only — they can't distinguish a 2,000-line file with 40 functions from a 50-line config file until they read it.

The symbol index is the mechanism. It parses source files via tree-sitter, extracts function/class/struct definitions, and stores them in a queryable table. The sidecar then builds a compact ~400-token manifest for prompt injection (per H24's 1,000-token ceiling).

Three open questions remained after ADR-001 settled the sidecar architecture:

1. **When does the index update?** Full rebuilds are expensive (6,400+ files). Per-query rebuilds add latency. Per-save rebuilds are unnecessary for research workflows where code changes between sessions, not during them.

2. **What code does it cover?** The 4 tracked repos contain 12 packages across TypeScript, Rust, and Python. Should the index also cover `node_modules` (~50K+ files)?

3. **Where does symbol data live?** E16 placed `symbol_index` in `harness.db` (sidecar-owned). But the working indexer already stores symbols in `research.db` with foreign keys to the `files` table — and agents benefit from querying symbols directly.

### Current State (Verified)

**A working symbol indexer exists.** `scripts/symbol-index/index.js` (294 lines) uses tree-sitter with 4 grammar packages (TypeScript/TSX, JavaScript, Rust, Python) to extract 14 symbol kinds.

Current database contents:

| Symbol Kind | Count |
|-------------|-------|
| function | 60,472 |
| method | 28,927 |
| const | 10,797 |
| interface | 8,051 |
| struct | 7,195 |
| impl | 5,743 |
| module | 4,049 |
| class | 3,302 |
| type_alias | 2,005 |
| enum | 1,529 |
| trait | 255 |
| static | 156 |
| variable | 146 |
| macro | 47 |
| **Total** | **132,674** |

Indexed across 6,402 files out of 10,936 indexable source files in 12 packages.

**Schema** (in `research.db`):

```sql
CREATE TABLE symbols (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  qualified_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  signature TEXT,
  parent_symbol_id INTEGER REFERENCES symbols(id),
  UNIQUE(file_id, qualified_name, kind)
);
-- Indexes: file_id, name, kind, qualified_name
```

**No update strategy exists.** The indexer is additive-only: once a file is indexed, it is never re-indexed even if the file changes. There is no file modification detection, no git-aware change detection, no invalidation of stale symbols.

**Ruv's code intelligence vision vs. reality.** ADR-035 specifies a `@claude-flow/plugin-code-intelligence` MCP plugin with 5 tools covering semantic search, architecture analysis, and refactoring impact prediction. The supporting code:

- `ruvector/npm/packages/ruvector/src/core/ast-parser.ts` (670 lines) — real tree-sitter code with dynamic grammar loading and `ImportInfo` extraction, but a library component with no indexing or persistence.
- `v3/@claude-flow/cli/src/ruvector/ast-analyzer.ts` — in-memory hash cache only, dies with the process.
- ADR-035's MCP tool definitions — typed interfaces with no persistence layer behind them.

None of these address index maintenance (when to rebuild) or integration with research.db.

---

## Decision

### D1: Git-diff incremental rebuild on session start (per I27)

The symbol index rebuilds incrementally when the sidecar starts or a new session begins:

```
git diff --name-only {last-indexed-commit}..HEAD
```

Only changed files are re-indexed. Unchanged files retain their existing symbols. Full rebuild occurs on first run or after schema migration.

**Staleness tolerance: one session.** If a file changes mid-session, the index won't reflect it until next session start. This is acceptable because:
- Research agents read code, they don't write it. Target repos don't change during a session.
- The symbol manifest is a routing hint (Priority 5 in D12's prompt budget), not a source of truth. Stale symbols degrade routing quality slightly; they don't produce wrong answers.

### D2: Index only our code (per I28)

The index covers the tracked packages registered in research.db's `packages` table — currently 12 packages across 4 repos (claude-flow, agentic-flow, agentdb, ruvector). No expansion to `node_modules` or external dependencies.

**Import extraction** (new, Phase 2 scope per F17) captures cross-boundary references without indexing external code:

```sql
CREATE TABLE symbol_imports (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id),
  imported_name TEXT NOT NULL,     -- 'Database'
  source_module TEXT NOT NULL,     -- 'better-sqlite3'
  is_external BOOLEAN NOT NULL,   -- true if not a tracked package
  line_number INTEGER
);
```

This records "file X uses Database from better-sqlite3" without indexing better-sqlite3 itself. Internal cross-references resolve via `symbols.name` — symbol names are unique enough within our repos.

### D3: Symbols stay in research.db, embeddings in harness.db (per I29, revising E16)

E16 placed all symbol data in `harness.db`. This ADR revises that placement:

| Data | Database | Owner | Rationale |
|------|----------|-------|-----------|
| Symbol names, kinds, signatures, line ranges | `research.db` | Indexer script | FK to `files`, useful for agent research queries |
| Symbol imports | `research.db` | Indexer script | FK to `files`, feeds auto-dependency population |
| Auto-populated dependencies | `research.db` | Indexer script | FK to `files`, replaces manual mapper work |
| Symbol embeddings (384-dim vectors) | `harness.db` | Sidecar | Generated by @ruvector/core, regenerable, ~200MB |
| Routing decisions using symbols | `harness.db` | Sidecar | Learning state, per E16 |

**Why research.db is the right home for structural symbol data:**

1. **Foreign key integrity.** `symbols.file_id` references `files(id)` with `ON DELETE CASCADE`. Moving symbols to harness.db would require either duplicating the files table or losing referential integrity (SQLite doesn't enforce cross-database foreign keys).

2. **Agent utility.** Research agents query symbols directly: "find all functions in the SONA domain," "list public interfaces in @ruvector/core." Putting symbols in harness.db makes them invisible to agents without a sidecar HTTP round-trip.

3. **No write contention.** The indexer runs as a batch job before sessions — never concurrently with agent writes. The single-writer concern that motivated E16's separation doesn't apply here.

4. **Zero additional complexity.** The sidecar already reads research.db (per E16: "Reads (never writes)"). Symbol queries are just more SELECT statements on the same connection.

**Why embeddings belong in harness.db:**

Embedding vectors are large (132K symbols x 384 dims x 4 bytes = ~200MB), regenerable from symbol names, and only consumed by the sidecar's HNSW search. They would bloat research.db without benefiting agents.

---

## Architecture

### Update Flow

```
┌──────────────────────────────────────────────────┐
│                SESSION START                      │
│                                                   │
│  1. Sidecar reads last_indexed_commit from        │
│     harness.db metadata table                     │
│                                                   │
│  2. git diff --name-only {last_sha}..HEAD         │
│     per tracked repo                              │
│                                                   │
│  3. For each changed file:                        │
│     DELETE FROM symbols WHERE file_id = ?          │
│     (in research.db)                              │
│                                                   │
│  4. Re-run tree-sitter parse on changed files     │
│     INSERT OR IGNORE into symbols table           │
│                                                   │
│  5. UPDATE metadata SET value = {current_sha}      │
│     (in harness.db)                               │
│                                                   │
│  6. Regenerate embeddings for new/changed symbols  │
│     (in harness.db, if semantic search enabled)   │
└──────────────────────────────────────────────────┘
```

### Data Flow at Query Time

```
Agent prompt assembly:

  ┌──────────┐    HTTP     ┌──────────┐   SELECT   ┌──────────────┐
  │  Hook    │───────────►│ Sidecar  │──────────►│ research.db  │
  │  Bridge  │   /manifest │          │  symbols   │ (symbols,    │
  └──────────┘             │          │  for file  │  files)      │
                           │          │◄───────────│              │
                           │          │  rows      └──────────────┘
                           │          │
                           │          │   SELECT   ┌──────────────┐
                           │          │──────────►│ harness.db   │
                           │          │  nearest   │ (embeddings, │
                           │          │  neighbors │  HNSW index) │
                           │          │◄───────────│              │
                           └────┬─────┘            └──────────────┘
                                │
                           Format ~400 token
                           manifest (top-10
                           symbols by relevance)
                                │
                           ◄────┘
                      Inject into prompt
                      (Priority 5 per D12)
```

### Manifest Format

The sidecar generates a compact symbol manifest per target file, within the ~400 token budget (per H24):

```
[SYM] @ruvector/sona/src/engine.rs
  struct SonaEngine { trajectories, config, state }
  fn record(trajectory: &Trajectory) -> Result<()>  [L42-L87]
  fn score(context: &Context) -> f64                [L89-L134]
  fn consolidate(fisher: &mut Fisher)               [L136-L198]
  impl Display for SonaEngine                       [L200-L215]
  const DEFAULT_LEARNING_RATE: f64                  [L12]
```

Top-10 symbols selected by: (1) exported/public symbols first, (2) structs/classes before functions, (3) larger span (more lines) ranked higher. When the token budget is tight, this manifest is the first thing dropped (Priority 5 in D12's enrichment order).

---

## Implementation

> **Phase numbering note:** The phases below (Phase 1–4) refer to ADR-006's internal delivery increments. All ADR-006 work lands within **ADR-008 Phase 2** of the harness-wide rollout. ADR-008 Phase 1 does not include symbol index work.

### Phase 1: Incremental Rebuild (~50 LOC added to indexer)

```javascript
// In sidecar, on session start:
const harnessDb = new Database('harness.db');
const researchDb = new Database('research.db');

// 1. Get last indexed commit per repo
const lastSha = harnessDb.prepare(
  'SELECT value FROM metadata WHERE key = ?'
).get('last_indexed_commit');

// 2. Find changed files
const changedFiles = execSync(
  `git diff --name-only ${lastSha?.value || 'HEAD~100'} HEAD`
).toString().split('\n').filter(Boolean);

// 3. Delete stale symbols for changed files
const deleteStale = researchDb.prepare(
  'DELETE FROM symbols WHERE file_id = ?'
);
const findFile = researchDb.prepare(
  'SELECT id FROM files WHERE relative_path = ?'
);

const deleteTransaction = researchDb.transaction((files) => {
  for (const filePath of files) {
    const file = findFile.get(filePath);
    if (file) deleteStale.run(file.id);
  }
});
deleteTransaction(changedFiles);

// 4. Re-run indexer (auto-skips files that still have symbols)
// 5. Update last-indexed commit
const currentSha = execSync('git rev-parse HEAD').toString().trim();
harnessDb.prepare(
  'INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)'
).run('last_indexed_commit', currentSha);
```

### Phase 2: Import Extraction (~40 LOC, Phase 2 scope per F17)

Extend the tree-sitter parse to capture import statements:

```javascript
// New query for TypeScript imports
const TS_IMPORT_QUERY = `
  (import_statement
    source: (string) @source
    (import_clause
      [(named_imports (import_specifier name: (identifier) @name))*
       (identifier) @default_name]))
`;

// After parsing symbols, extract imports
function extractImports(tree, sourceCode, fileId) {
  const query = tsLanguage.query(TS_IMPORT_QUERY);
  const matches = query.matches(tree.rootNode);
  for (const match of matches) {
    const source = match.captures.find(c => c.name === 'source');
    const name = match.captures.find(c => c.name === 'name' || c.name === 'default_name');
    if (source && name) {
      insertImport.run(fileId, name.node.text, source.node.text,
        isExternal(source.node.text) ? 1 : 0, name.node.startPosition.row + 1);
    }
  }
}
```

### Phase 3: Auto-Dependency Population (Phase 2 scope per F17)

Once `symbol_imports` exists, auto-populate the `dependencies` table:

```sql
INSERT OR IGNORE INTO dependencies (source_file_id, target_file_id, relationship, evidence)
SELECT si.file_id, tf.id, 'imports', si.source_module
FROM symbol_imports si
JOIN files tf ON tf.relative_path LIKE '%' || si.source_module || '%'
WHERE si.is_external = false;
```

This replaces manual mapper-agent work for import-level dependencies. Call-graph dependencies (function A calls function B) remain agent work — they require deeper analysis.

### Phase 4: Symbol Embeddings (post-MVP)

```sql
-- In harness.db
CREATE TABLE symbol_embeddings (
  symbol_id INTEGER PRIMARY KEY,  -- matches research.db symbols.id
  embedding BLOB NOT NULL,         -- 384-dim Float32Array
  last_computed TEXT NOT NULL
);
```

Generated by the sidecar's `@ruvector/core` VectorDb. Enables semantic search ("find functions similar to `record_trajectory`") via HNSW nearest-neighbor queries.

### File Paths

| Component | Path | LOC |
|-----------|------|-----|
| Current indexer | `scripts/symbol-index/index.js` | 294 |
| Incremental rebuild (Phase 1) | Sidecar startup module | ~50 |
| Import extraction (Phase 2) | Extension to indexer | ~40 |
| Manifest formatter | Sidecar HTTP handler | ~30 |
| Embedding generator | Sidecar @ruvector/core integration | ~60 |

### Metadata Schema Addition (harness.db)

```sql
-- Generic key-value for sidecar bookkeeping
CREATE TABLE IF NOT EXISTS metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Stores: last_indexed_commit, index_schema_version, etc.
```

---

## Consequences

### Positive

1. **Agents get structural context without reading files first.** A 400-token manifest tells the agent what's in a file before it spends a tool call (and ~2K tokens) reading it.

2. **Incremental rebuild keeps startup fast.** Only changed files are re-indexed. For typical between-session changes (10-50 files), this takes <5 seconds vs. 30-60 seconds for a full rebuild.

3. **research.db placement preserves referential integrity.** Symbols maintain FK relationships to files, enabling rich cross-queries (symbols-by-domain, symbols-by-severity) without cross-DB joins.

4. **Import extraction automates dependency mapping.** The most tedious mapper-agent task (tracing import chains) becomes a batch operation.

### Negative

1. **One-session staleness window.** Files changed mid-session won't be reflected in the symbol index until the next session. This is a deliberate trade-off: accuracy vs. rebuild cost.

2. **E16 revision creates a mixed ownership model.** Structural symbols in research.db (indexer-owned) + embeddings in harness.db (sidecar-owned) means two writers touch symbol-related data in different databases. Mitigated by: the indexer runs before the sidecar starts processing; the two datasets join on `symbol_id` but are independently valid.

3. **Tree-sitter grammar dependency.** The indexer requires 4 native grammar packages (`tree-sitter-typescript`, `tree-sitter-javascript`, `tree-sitter-rust`, `tree-sitter-python`). These are native Node addons that must be compiled for the host platform.

### Risks

1. **Git history may not be available.** If a repo is shallow-cloned or the last-indexed commit is garbage-collected, `git diff` fails. Mitigation: fall back to full rebuild when `git diff` returns a non-zero exit code.

2. **Symbol count growth.** 132K symbols across 6,402 files is manageable. If repos grow 10x, the ~400-token manifest selection logic (top-10 by relevance) becomes more important — and possibly wrong without embeddings. Mitigation: Phase 4 (semantic embeddings) addresses this.

3. **Cross-DB ID drift.** `symbol_embeddings.symbol_id` in harness.db references `symbols.id` in research.db, but there's no enforced FK. If the indexer re-creates symbols (changing IDs), stale embeddings persist. Mitigation: clear `symbol_embeddings` whenever the indexer deletes symbols for a file.

---

## Alternatives Considered

### A1: Rebuild on every query

Rejected. The indexer parses 6,400+ files. Even incremental queries against tree-sitter add 10-100ms per file. Per-query rebuilds would blow H24's token/latency budget.

### A2: Rebuild on file save (watch mode)

Rejected. Research sessions don't continuously edit target repos. A file-watcher would consume resources monitoring files that don't change during sessions. The git-diff approach captures all between-session changes in one batch.

### A3: Index node_modules and external dependencies

Rejected. `node_modules` for claude-flow alone contains ~50K+ files. Indexing them would 10x the symbol count for marginal value — agents research our code, not library internals. TypeScript `.d.ts` files already provide type information to IDEs; duplicating it is waste.

### A4: All symbol data in harness.db (original E16 design)

Rejected. Breaking the FK to `files(id)` means either duplicating the files table in harness.db or losing referential integrity. Agents lose the ability to query symbols directly (e.g., "find all structs in the memory-and-learning domain"). The write-contention concern doesn't apply — the indexer is a batch job, not a concurrent writer.

### A5: All symbol data in a third database (symbols.db)

Rejected. A third database adds configuration complexity and another WAL file for no benefit. The symbols table (132K rows, ~15MB) is small relative to research.db.

### A6: Skip the symbol index entirely, use filename heuristics

Rejected. Filename-only context can't distinguish a 2,000-line module from a 50-line helper. Symbol manifests provide the structural signal that makes routing and prioritization meaningful. H24 budgets 400 tokens for this — it's a bargain for the information density.

---

## Verification

Per F19's 3-tier testing strategy:

### Tier 1: Offline Replay

- Run the incremental indexer on the existing 148 session transcripts. Verify that `git diff`-based rebuilds produce the same symbol set as full rebuilds (within the one-session staleness window).
- Measure incremental rebuild times for typical between-session diffs (10, 50, 200, 500 changed files).

### Tier 2: Shadow Mode

- Generate symbol manifests for files that agents actually read during sessions. Compare agent performance (task completion, file-read efficiency) with and without the manifest in the prompt.
- Validate the ~400-token budget: measure actual manifest sizes across the top-100 most-queried files.

### Tier 3: A/B Testing

- Run paired sessions: one with symbol manifests (Priority 5 in prompt), one without. Measure:
  - File reads per task (fewer reads = manifest is helping)
  - Routing accuracy (per K34's 60% threshold)
  - Token overhead (must stay under H24's 1,000-token ceiling with manifest included)

### Correctness Checks

- UNIQUE constraint `(file_id, qualified_name, kind)` prevents duplicate symbols.
- `ON DELETE CASCADE` from `files(id)` ensures orphan cleanup when files are removed from the registry.
- `INSERT OR IGNORE` makes full rebuilds idempotent — safe to run repeatedly.

---

## References

### Question IDs

- **I27** — Update strategy: git-diff incremental, one-session staleness tolerance
- **I28** — Resolution boundary: 4 repos only, import extraction for cross-boundary metadata
- **I29** — Research DB interaction: symbols in research.db (revising E16), embeddings in harness.db

### Cross-ADR Links

- **ADR-001** (E14): Sidecar owns the session-start lifecycle where incremental rebuild runs
- **ADR-004** (D12): Symbol manifests are Priority 5 in the structured prompt budget — dropped first under pressure
- **ADR-005** (H24): 1,000-token ceiling; symbol manifest budgeted at ~400 tokens for top-10 symbols
- **E16**: Revised — `symbol_index` table stays in research.db; only `symbol_embeddings` moves to harness.db
- **K33**: Symbol index failure degrades to file-path-only context (empty manifest), never blocks

### Source Files

- `scripts/symbol-index/index.js` (294 lines) — working tree-sitter indexer
- `ruvector/npm/packages/ruvector/src/core/ast-parser.ts` (670 lines) — tree-sitter library component (no persistence)
- `research.db` schema: `symbols`, `files`, `packages` tables
