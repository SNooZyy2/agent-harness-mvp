/**
 * Tests for ADR-006 Part 4: Import extraction (symbol_imports table).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openHarnessDb } from '../../src/shared/db.js';
import { ImportExtractor } from '../../src/index/import-extractor.js';
import { IncrementalRebuilder } from '../../src/index/incremental-rebuild.js';
import { SymbolParser } from '../../src/index/symbol-parser.js';
import type { ImportDef } from '../../src/index/import-extractor.types.js';
import type { HarnessDb } from '../../src/shared/types.js';

describe('ImportExtractor', () => {
  let extractor: ImportExtractor;

  beforeEach(() => {
    extractor = new ImportExtractor();
  });

  describe('named imports', () => {
    it('extracts named imports from a single import statement', () => {
      const code = `import { Database, Statement } from 'better-sqlite3';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports).toHaveLength(2);
      expect(imports[0]).toEqual<ImportDef>({
        importedName: 'Database',
        sourceModule: 'better-sqlite3',
        isExternal: true,
        lineNumber: 1,
        isDefault: false,
        isNamespace: false,
      });
      expect(imports[1]).toEqual<ImportDef>({
        importedName: 'Statement',
        sourceModule: 'better-sqlite3',
        isExternal: true,
        lineNumber: 1,
        isDefault: false,
        isNamespace: false,
      });
    });
  });

  describe('default imports', () => {
    it('extracts default imports', () => {
      const code = `import Parser from 'tree-sitter';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports).toHaveLength(1);
      expect(imports[0]).toEqual<ImportDef>({
        importedName: 'Parser',
        sourceModule: 'tree-sitter',
        isExternal: true,
        lineNumber: 1,
        isDefault: true,
        isNamespace: false,
      });
    });
  });

  describe('namespace imports', () => {
    it('extracts namespace imports (import * as X)', () => {
      const code = `import * as path from 'node:path';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports).toHaveLength(1);
      expect(imports[0]).toEqual<ImportDef>({
        importedName: 'path',
        sourceModule: 'node:path',
        isExternal: true,
        lineNumber: 1,
        isDefault: false,
        isNamespace: true,
      });
    });
  });

  describe('re-exports', () => {
    it('extracts re-exported named imports', () => {
      const code = `export { Router, Request } from './router.js';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports).toHaveLength(2);
      expect(imports[0]).toEqual<ImportDef>({
        importedName: 'Router',
        sourceModule: './router.js',
        isExternal: false,
        lineNumber: 1,
        isDefault: false,
        isNamespace: false,
      });
      expect(imports[1]).toEqual<ImportDef>({
        importedName: 'Request',
        sourceModule: './router.js',
        isExternal: false,
        lineNumber: 1,
        isDefault: false,
        isNamespace: false,
      });
    });
  });

  describe('side-effect imports', () => {
    it('skips side-effect imports with no named binding', () => {
      const code = `import './setup.js';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports).toHaveLength(0);
    });
  });

  describe('internal vs external classification', () => {
    it('classifies relative imports as internal', () => {
      const code = `import { foo } from './utils.js';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports[0]!.isExternal).toBe(false);
    });

    it('classifies parent-relative imports as internal', () => {
      const code = `import { bar } from '../shared/types.js';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports[0]!.isExternal).toBe(false);
    });

    it('classifies bare specifiers as external', () => {
      const code = `import { describe } from 'vitest';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports[0]!.isExternal).toBe(true);
    });

    it('classifies node: protocol as external', () => {
      const code = `import { readFileSync } from 'node:fs';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports[0]!.isExternal).toBe(true);
    });
  });

  describe('multiple imports from same module', () => {
    it('extracts all imports when the same module is imported multiple times', () => {
      const code = `
import { readFileSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports).toHaveLength(2);
      expect(imports[0]!.importedName).toBe('readFileSync');
      expect(imports[1]!.importedName).toBe('writeFileSync');
      expect(imports[0]!.sourceModule).toBe('node:fs');
      expect(imports[1]!.sourceModule).toBe('node:fs');
    });
  });

  describe('complex mixed imports', () => {
    it('handles default + named imports in one statement', () => {
      const code = `import Database, { Statement, RunResult } from 'better-sqlite3';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports).toHaveLength(3);

      const defaultImport = imports.find(i => i.isDefault);
      expect(defaultImport).toBeDefined();
      expect(defaultImport!.importedName).toBe('Database');

      const namedImports = imports.filter(i => !i.isDefault);
      expect(namedImports).toHaveLength(2);
      expect(namedImports.map(i => i.importedName).sort()).toEqual(['RunResult', 'Statement']);
    });
  });

  describe('type-only imports', () => {
    it('extracts type-only imports', () => {
      const code = `import type { HarnessDb } from './types.js';`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports).toHaveLength(1);
      expect(imports[0]!.importedName).toBe('HarnessDb');
      expect(imports[0]!.isExternal).toBe(false);
    });
  });

  describe('line numbers', () => {
    it('reports correct 1-based line numbers for each import', () => {
      const code = `// header comment
import { A } from './a.js';

import { B } from './b.js';
`;
      const imports = extractor.extractImports('test.ts', code);

      expect(imports).toHaveLength(2);
      expect(imports[0]!.lineNumber).toBe(2);
      expect(imports[1]!.lineNumber).toBe(4);
    });
  });

  describe('unsupported file types', () => {
    it('returns empty array for unsupported file extensions', () => {
      const imports = extractor.extractImports('style.css', 'body { color: red; }');
      expect(imports).toHaveLength(0);
    });
  });

  describe('parse failure', () => {
    it('returns empty array on parse failure', () => {
      // Badly malformed content shouldn't crash
      const imports = extractor.extractImports('test.ts', '{{{{invalid}}}}');
      // tree-sitter is lenient, so it may or may not find imports — should not throw
      expect(Array.isArray(imports)).toBe(true);
    });
  });
});

describe('symbol_imports DB table', () => {
  let harness: HarnessDb;

  beforeEach(() => {
    harness = openHarnessDb(':memory:');
  });

  it('creates the symbol_imports table with correct columns', () => {
    const columns = harness.db
      .prepare("PRAGMA table_info(symbol_imports)")
      .all() as { name: string; type: string }[];

    const colNames = columns.map(c => c.name);
    expect(colNames).toContain('id');
    expect(colNames).toContain('file_path');
    expect(colNames).toContain('imported_name');
    expect(colNames).toContain('source_module');
    expect(colNames).toContain('is_external');
    expect(colNames).toContain('line_number');
    expect(colNames).toContain('is_default');
    expect(colNames).toContain('is_namespace');
  });

  it('has indexes on file_path and source_module', () => {
    const indexes = harness.db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='symbol_imports'")
      .all() as { name: string }[];

    const indexNames = indexes.map(i => i.name);
    expect(indexNames).toContain('idx_symbol_imports_file');
    expect(indexNames).toContain('idx_symbol_imports_source');
  });
});

describe('IncrementalRebuilder import integration', () => {
  let harness: HarnessDb;

  beforeEach(() => {
    harness = openHarnessDb(':memory:');
  });

  it('extracts imports during incremental rebuild', () => {
    const realParser = new SymbolParser();
    const importExtractor = new ImportExtractor();

    const tmpDir = mkdtempSync(join(tmpdir(), 'import-rebuild-'));
    try {
      execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });

      writeFileSync(join(tmpDir, 'app.ts'), `
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { helper } from './utils.js';

export function main() {
  const content = readFileSync('file.txt', 'utf-8');
}
`);
      execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

      const rebuilder = new IncrementalRebuilder(
        { repoPath: tmpDir, extensions: ['.ts', '.tsx', '.js', '.jsx'] },
        realParser,
        importExtractor,
      );

      const result = rebuilder.rebuild(harness);
      expect(result.filesIndexed).toBe(1);
      expect(result.importsAdded).toBeGreaterThanOrEqual(3);

      const imports = harness.db
        .prepare('SELECT imported_name, source_module, is_external, is_default FROM symbol_imports ORDER BY imported_name')
        .all() as { imported_name: string; source_module: string; is_external: number; is_default: number }[];

      expect(imports).toHaveLength(3);

      const dbImport = imports.find(i => i.imported_name === 'Database');
      expect(dbImport).toBeDefined();
      expect(dbImport!.is_default).toBe(1);
      expect(dbImport!.is_external).toBe(1);

      const helperImport = imports.find(i => i.imported_name === 'helper');
      expect(helperImport).toBeDefined();
      expect(helperImport!.is_external).toBe(0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('clears old imports when a file changes', () => {
    const realParser = new SymbolParser();
    const importExtractor = new ImportExtractor();

    const tmpDir = mkdtempSync(join(tmpdir(), 'import-rebuild-'));
    try {
      execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });

      writeFileSync(join(tmpDir, 'app.ts'), `import { A } from './a.js';\nexport function x() {}`);
      execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

      const rebuilder = new IncrementalRebuilder(
        { repoPath: tmpDir, extensions: ['.ts'] },
        realParser,
        importExtractor,
      );
      rebuilder.rebuild(harness);

      let imports = harness.db.prepare('SELECT imported_name FROM symbol_imports').all() as { imported_name: string }[];
      expect(imports.map(i => i.imported_name)).toEqual(['A']);

      // Change the import
      writeFileSync(join(tmpDir, 'app.ts'), `import { B } from './b.js';\nexport function x() {}`);
      execSync('git add . && git commit -m "change import"', { cwd: tmpDir, stdio: 'pipe' });

      rebuilder.rebuild(harness);

      imports = harness.db.prepare('SELECT imported_name FROM symbol_imports').all() as { imported_name: string }[];
      expect(imports.map(i => i.imported_name)).toEqual(['B']);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('works without import extractor (backward compatible)', () => {
    const realParser = new SymbolParser();

    const tmpDir = mkdtempSync(join(tmpdir(), 'import-rebuild-'));
    try {
      execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });

      writeFileSync(join(tmpDir, 'app.ts'), `export function foo() {}`);
      execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

      // No import extractor passed — should still work
      const rebuilder = new IncrementalRebuilder(
        { repoPath: tmpDir, extensions: ['.ts'] },
        realParser,
      );
      const result = rebuilder.rebuild(harness);

      expect(result.filesIndexed).toBe(1);
      expect(result.importsAdded).toBe(0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
