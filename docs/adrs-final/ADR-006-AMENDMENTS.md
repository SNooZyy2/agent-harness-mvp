# ADR-006 Amendments

Scoping decisions made during Phase 2 implementation that diverge from
the original ADR-006 specification.

---

## Amendment 1: Symbols stored in harness.db, not research.db

**ADR-006 D3 specifies:** Symbol names, kinds, signatures, and line ranges
belong in `research.db` with a foreign key to `files(id)` for referential
integrity and `ON DELETE CASCADE` orphan cleanup.

**Implementation decision:** Symbols are stored in `harness.db` using
`file_path TEXT` instead of `file_id INTEGER REFERENCES files(id)`.

**Rationale:** ADR-006 was written for the ruvnet research context, where
the indexer parses 12 packages across 4 tracked repos that are already
registered in `research.db`'s `files` table. The harness indexes its *own*
codebase (the agent-harness-mvp repository), which has no presence in
`research.db`'s `files` table. Creating FK references to a table that
doesn't contain the harness's source files would be meaningless.

Using `file_path TEXT` with a UNIQUE constraint on
`(file_path, qualified_name, kind)` preserves uniqueness guarantees.
Orphan cleanup is handled by explicit `DELETE FROM symbols WHERE file_path = ?`
before re-indexing a file, rather than relying on CASCADE.

**Affected files:** `src/shared/db.ts` (schema), `src/index/incremental-rebuild.ts`
(queries).

---

## Amendment 2: Only TypeScript/JavaScript grammars loaded

**ADR-006 D2 specifies:** The index covers 12 packages across 4 repos
including TypeScript, Rust, and Python, using 4 tree-sitter grammar
packages (`tree-sitter-typescript`, `tree-sitter-javascript`,
`tree-sitter-rust`, `tree-sitter-python`).

**Implementation decision:** Phase 2 loads only TypeScript and TSX grammars
(which also cover JavaScript and JSX as subsets).

**Rationale:** The harness indexes its own codebase, which is written
entirely in TypeScript. Rust and Python grammars are not needed because
there are no Rust or Python files in the harness repository. Adding
unused native grammar packages would increase install size and build
complexity for zero benefit.

If future phases extend the harness to index external repositories
(e.g., ruvnet repos), Rust and Python grammar support can be added at
that time by extending the `SUPPORTED_EXTENSIONS` map in
`src/index/symbol-parser.ts` and `src/index/import-extractor.ts`.

**Affected files:** `src/index/symbol-parser.ts`, `src/index/import-extractor.ts`.
