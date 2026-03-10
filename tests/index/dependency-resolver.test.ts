/**
 * ADR-006 Part 5: Auto-dependency population from imports.
 * Tests for DependencyResolver.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';
import { DependencyResolver } from '../../src/index/dependency-resolver.js';

function insertSymbol(harness: HarnessDb, filePath: string): void {
  harness.db
    .prepare(
      `INSERT OR IGNORE INTO symbols (file_path, name, qualified_name, kind, line_start, line_end)
       VALUES (?, 'X', 'X', 'class', 1, 10)`,
    )
    .run(filePath);
}

function insertImport(
  harness: HarnessDb,
  filePath: string,
  sourceModule: string,
  isExternal: 0 | 1 = 0,
): void {
  harness.db
    .prepare(
      `INSERT INTO symbol_imports (file_path, imported_name, source_module, is_external, line_number, is_default, is_namespace)
       VALUES (?, 'X', ?, ?, 1, 0, 0)`,
    )
    .run(filePath, sourceModule, isExternal);
}

describe('DependencyResolver', () => {
  let harness: HarnessDb;
  let resolver: DependencyResolver;

  beforeEach(() => {
    harness = openHarnessDb(':memory:');
    resolver = new DependencyResolver();
  });

  afterEach(() => {
    harness.close();
  });

  it('resolves ./foo to foo.ts when foo.ts is indexed', () => {
    insertSymbol(harness, 'src/foo.ts');
    insertImport(harness, 'src/bar.ts', './foo');

    const result = resolver.resolveAndPopulate(harness);

    expect(result.resolved).toBe(1);
    expect(result.unresolved).toBe(0);

    const deps = harness.db
      .prepare('SELECT * FROM file_dependencies')
      .all() as Array<{ source_path: string; target_path: string; relationship: string; evidence: string }>;
    expect(deps).toHaveLength(1);
    expect(deps[0].source_path).toBe('src/bar.ts');
    expect(deps[0].target_path).toBe('src/foo.ts');
    expect(deps[0].relationship).toBe('imports');
    expect(deps[0].evidence).toBe('./foo');
  });

  it('resolves ./foo to foo/index.ts when foo.ts is not indexed', () => {
    insertSymbol(harness, 'src/foo/index.ts');
    insertImport(harness, 'src/bar.ts', './foo');

    const result = resolver.resolveAndPopulate(harness);

    expect(result.resolved).toBe(1);
    expect(result.unresolved).toBe(0);

    const deps = harness.db
      .prepare('SELECT target_path FROM file_dependencies')
      .all() as Array<{ target_path: string }>;
    expect(deps[0].target_path).toBe('src/foo/index.ts');
  });

  it('resolves ../shared/types relative paths', () => {
    insertSymbol(harness, 'src/shared/types.ts');
    insertImport(harness, 'src/routing/router.ts', '../shared/types');

    const result = resolver.resolveAndPopulate(harness);

    expect(result.resolved).toBe(1);

    const deps = harness.db
      .prepare('SELECT * FROM file_dependencies')
      .all() as Array<{ source_path: string; target_path: string }>;
    expect(deps[0].source_path).toBe('src/routing/router.ts');
    expect(deps[0].target_path).toBe('src/shared/types.ts');
  });

  it('skips external imports (node_modules)', () => {
    insertImport(harness, 'src/bar.ts', 'better-sqlite3', 1);

    const result = resolver.resolveAndPopulate(harness);

    expect(result.resolved).toBe(0);
    expect(result.unresolved).toBe(0);

    const deps = harness.db.prepare('SELECT COUNT(*) as cnt FROM file_dependencies').get() as { cnt: number };
    expect(deps.cnt).toBe(0);
  });

  it('UNIQUE constraint prevents duplicate dependencies', () => {
    insertSymbol(harness, 'src/foo.ts');
    insertImport(harness, 'src/bar.ts', './foo');
    // Insert a second import from same file to same module
    harness.db
      .prepare(
        `INSERT INTO symbol_imports (file_path, imported_name, source_module, is_external, line_number, is_default, is_namespace)
         VALUES ('src/bar.ts', 'Y', './foo', 0, 2, 0, 0)`,
      )
      .run();

    const result = resolver.resolveAndPopulate(harness);

    // Both imports resolve, but only one dependency row is created
    expect(result.resolved).toBe(2);
    const deps = harness.db.prepare('SELECT COUNT(*) as cnt FROM file_dependencies').get() as { cnt: number };
    expect(deps.cnt).toBe(1);
  });

  it('handles unresolvable imports gracefully (counted as unresolved)', () => {
    // No symbols inserted for the target module
    insertImport(harness, 'src/bar.ts', './nonexistent');

    const result = resolver.resolveAndPopulate(harness);

    expect(result.resolved).toBe(0);
    expect(result.unresolved).toBe(1);
  });

  it('resolves imports with .js extension suffix', () => {
    insertSymbol(harness, 'src/shared/types.ts');
    insertImport(harness, 'src/bar.ts', './shared/types.js');

    const result = resolver.resolveAndPopulate(harness);

    expect(result.resolved).toBe(1);
    const deps = harness.db
      .prepare('SELECT target_path FROM file_dependencies')
      .all() as Array<{ target_path: string }>;
    expect(deps[0].target_path).toBe('src/shared/types.ts');
  });

  it('resolves tsx and jsx extensions', () => {
    insertSymbol(harness, 'src/components/App.tsx');
    insertImport(harness, 'src/main.ts', './components/App');

    const result = resolver.resolveAndPopulate(harness);

    expect(result.resolved).toBe(1);
    const deps = harness.db
      .prepare('SELECT target_path FROM file_dependencies')
      .all() as Array<{ target_path: string }>;
    expect(deps[0].target_path).toBe('src/components/App.tsx');
  });

  it('clears old dependencies before repopulating', () => {
    insertSymbol(harness, 'src/foo.ts');
    insertImport(harness, 'src/bar.ts', './foo');

    // First run
    resolver.resolveAndPopulate(harness);

    // Remove the import
    harness.db.prepare('DELETE FROM symbol_imports').run();

    // Second run should clear old deps
    const result = resolver.resolveAndPopulate(harness);

    expect(result.resolved).toBe(0);
    const deps = harness.db.prepare('SELECT COUNT(*) as cnt FROM file_dependencies').get() as { cnt: number };
    expect(deps.cnt).toBe(0);
  });

  it('handles multiple files with multiple dependencies', () => {
    insertSymbol(harness, 'src/a.ts');
    insertSymbol(harness, 'src/b.ts');
    insertSymbol(harness, 'src/c.ts');

    insertImport(harness, 'src/a.ts', './b');
    insertImport(harness, 'src/a.ts', './c');
    insertImport(harness, 'src/b.ts', './c');

    const result = resolver.resolveAndPopulate(harness);

    expect(result.resolved).toBe(3);
    expect(result.unresolved).toBe(0);

    const deps = harness.db.prepare('SELECT COUNT(*) as cnt FROM file_dependencies').get() as { cnt: number };
    expect(deps.cnt).toBe(3);
  });
});
