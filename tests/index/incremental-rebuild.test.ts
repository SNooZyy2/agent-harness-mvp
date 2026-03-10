/**
 * Tests for ADR-006 Part 3: Git-diff incremental rebuild on session start.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, unlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openHarnessDb } from '../../src/shared/db.js';
import { getMetadata, setMetadata } from '../../src/shared/metadata.js';
import { IncrementalRebuilder } from '../../src/index/incremental-rebuild.js';
import { SymbolParser } from '../../src/index/symbol-parser.js';
import type { SymbolParserLike, SymbolDef } from '../../src/index/symbol-parser.types.js';
import type { HarnessDb } from '../../src/shared/types.js';

/** Create a mock SymbolParser that returns canned symbols for known files. */
function createMockParser(fileSymbols: Map<string, SymbolDef[]>): SymbolParserLike {
  return {
    isSupported(filePath: string): boolean {
      const ext = filePath.slice(filePath.lastIndexOf('.'));
      return ['.ts', '.tsx', '.js', '.jsx'].includes(ext);
    },
    parseFile(_filePath: string, content: string): SymbolDef[] {
      // Return symbols based on content or file name
      for (const [key, symbols] of fileSymbols) {
        if (content.includes(key)) return symbols;
      }
      return [];
    },
  };
}

function makeSymbol(overrides: Partial<SymbolDef> & { name: string }): SymbolDef {
  return {
    name: overrides.name,
    qualifiedName: overrides.qualifiedName ?? overrides.name,
    kind: overrides.kind ?? 'function',
    lineStart: overrides.lineStart ?? 1,
    lineEnd: overrides.lineEnd ?? 5,
    signature: overrides.signature ?? null,
    parentName: overrides.parentName ?? null,
  };
}

describe('IncrementalRebuilder', () => {
  let harness: HarnessDb;

  beforeEach(() => {
    harness = openHarnessDb(':memory:');
  });

  describe('unit tests (mocked git/fs)', () => {
    it('performs full rebuild when no last_indexed_commit exists', () => {
      const symbols = new Map<string, SymbolDef[]>([
        ['MARKER_A', [makeSymbol({ name: 'funcA' })]],
        ['MARKER_B', [makeSymbol({ name: 'funcB' })]],
      ]);
      const parser = createMockParser(symbols);

      // Create a temp git repo with two files
      const tmpDir = mkdtempSync(join(tmpdir(), 'rebuild-test-'));
      try {
        execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
        execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });
        writeFileSync(join(tmpDir, 'a.ts'), '// MARKER_A\nfunction funcA() {}');
        writeFileSync(join(tmpDir, 'b.ts'), '// MARKER_B\nfunction funcB() {}');
        execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

        const rebuilder = new IncrementalRebuilder({ repoPath: tmpDir, extensions: ['.ts'] }, parser);
        const result = rebuilder.rebuild(harness);

        expect(result.isFullRebuild).toBe(true);
        expect(result.filesChanged).toBe(2);
        expect(result.filesIndexed).toBe(2);
        expect(result.symbolsAdded).toBeGreaterThanOrEqual(2);

        // Verify symbols in DB
        const rows = harness.db.prepare('SELECT name FROM symbols ORDER BY name').all() as { name: string }[];
        expect(rows.map(r => r.name)).toEqual(['funcA', 'funcB']);

        // Verify last_indexed_commit was set
        expect(getMetadata(harness, 'last_indexed_commit')).toBeTruthy();
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('performs incremental rebuild only for changed files', () => {
      const symbols = new Map<string, SymbolDef[]>([
        ['MARKER_A', [makeSymbol({ name: 'funcA' })]],
        ['MARKER_B_V2', [makeSymbol({ name: 'funcB_v2' })]],
        ['MARKER_B', [makeSymbol({ name: 'funcB' })]],
      ]);
      const parser = createMockParser(symbols);

      const tmpDir = mkdtempSync(join(tmpdir(), 'rebuild-test-'));
      try {
        execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
        execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });
        writeFileSync(join(tmpDir, 'a.ts'), '// MARKER_A\nfunction funcA() {}');
        writeFileSync(join(tmpDir, 'b.ts'), '// MARKER_B\nfunction funcB() {}');
        execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

        // Full rebuild first
        const rebuilder = new IncrementalRebuilder({ repoPath: tmpDir, extensions: ['.ts'] }, parser);
        rebuilder.rebuild(harness);

        // Modify only b.ts and commit
        writeFileSync(join(tmpDir, 'b.ts'), '// MARKER_B_V2\nfunction funcB_v2() {}');
        execSync('git add . && git commit -m "update b"', { cwd: tmpDir, stdio: 'pipe' });

        const result = rebuilder.rebuild(harness);

        expect(result.isFullRebuild).toBe(false);
        expect(result.filesChanged).toBe(1);
        expect(result.filesIndexed).toBe(1);

        // funcA should still be there, funcB replaced by funcB_v2
        const rows = harness.db.prepare('SELECT name FROM symbols ORDER BY name').all() as { name: string }[];
        expect(rows.map(r => r.name)).toEqual(['funcA', 'funcB_v2']);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('removes symbols for deleted files', () => {
      const symbols = new Map<string, SymbolDef[]>([
        ['MARKER_A', [makeSymbol({ name: 'funcA' })]],
        ['MARKER_B', [makeSymbol({ name: 'funcB' })]],
      ]);
      const parser = createMockParser(symbols);

      const tmpDir = mkdtempSync(join(tmpdir(), 'rebuild-test-'));
      try {
        execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
        execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });
        writeFileSync(join(tmpDir, 'a.ts'), '// MARKER_A\nfunction funcA() {}');
        writeFileSync(join(tmpDir, 'b.ts'), '// MARKER_B\nfunction funcB() {}');
        execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

        const rebuilder = new IncrementalRebuilder({ repoPath: tmpDir, extensions: ['.ts'] }, parser);
        rebuilder.rebuild(harness);

        // Delete b.ts and commit
        unlinkSync(join(tmpDir, 'b.ts'));
        execSync('git add . && git commit -m "delete b"', { cwd: tmpDir, stdio: 'pipe' });

        const result = rebuilder.rebuild(harness);

        expect(result.isFullRebuild).toBe(false);
        expect(result.filesChanged).toBe(1);
        expect(result.symbolsRemoved).toBeGreaterThanOrEqual(1);

        // Only funcA should remain
        const rows = harness.db.prepare('SELECT name FROM symbols ORDER BY name').all() as { name: string }[];
        expect(rows.map(r => r.name)).toEqual(['funcA']);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('falls back to full rebuild when git diff fails', () => {
      const symbols = new Map<string, SymbolDef[]>([
        ['MARKER_A', [makeSymbol({ name: 'funcA' })]],
      ]);
      const parser = createMockParser(symbols);

      const tmpDir = mkdtempSync(join(tmpdir(), 'rebuild-test-'));
      try {
        execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
        execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });
        writeFileSync(join(tmpDir, 'a.ts'), '// MARKER_A\nfunction funcA() {}');
        execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

        // Set a bogus last_indexed_commit that doesn't exist
        setMetadata(harness, 'last_indexed_commit', 'deadbeef1234567890deadbeef1234567890dead');

        const rebuilder = new IncrementalRebuilder({ repoPath: tmpDir, extensions: ['.ts'] }, parser);
        const result = rebuilder.rebuild(harness);

        // Should fall back to full rebuild
        expect(result.isFullRebuild).toBe(true);
        expect(result.filesIndexed).toBeGreaterThanOrEqual(1);

        const rows = harness.db.prepare('SELECT name FROM symbols').all() as { name: string }[];
        expect(rows.map(r => r.name)).toContain('funcA');
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('only indexes supported extensions', () => {
      const symbols = new Map<string, SymbolDef[]>([
        ['MARKER_TS', [makeSymbol({ name: 'tsFunc' })]],
      ]);
      const parser = createMockParser(symbols);

      const tmpDir = mkdtempSync(join(tmpdir(), 'rebuild-test-'));
      try {
        execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
        execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });
        writeFileSync(join(tmpDir, 'code.ts'), '// MARKER_TS\nfunction tsFunc() {}');
        writeFileSync(join(tmpDir, 'style.css'), '.foo { color: red; }');
        writeFileSync(join(tmpDir, 'data.json'), '{"key": "value"}');
        execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

        const rebuilder = new IncrementalRebuilder({ repoPath: tmpDir, extensions: ['.ts'] }, parser);
        const result = rebuilder.rebuild(harness);

        // Only the .ts file should be indexed
        expect(result.filesIndexed).toBe(1);
        const rows = harness.db.prepare('SELECT name FROM symbols').all() as { name: string }[];
        expect(rows.map(r => r.name)).toEqual(['tsFunc']);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('returns accurate result stats', () => {
      const symbols = new Map<string, SymbolDef[]>([
        ['MARKER_A', [makeSymbol({ name: 'func1' }), makeSymbol({ name: 'func2' })]],
      ]);
      const parser = createMockParser(symbols);

      const tmpDir = mkdtempSync(join(tmpdir(), 'rebuild-test-'));
      try {
        execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
        execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });
        writeFileSync(join(tmpDir, 'a.ts'), '// MARKER_A\nfunction func1() {}\nfunction func2() {}');
        execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

        const rebuilder = new IncrementalRebuilder({ repoPath: tmpDir, extensions: ['.ts'] }, parser);
        const result = rebuilder.rebuild(harness);

        expect(result.filesChanged).toBe(1);
        expect(result.filesIndexed).toBe(1);
        expect(result.symbolsAdded).toBe(2);
        expect(result.symbolsRemoved).toBe(0);
        expect(result.durationMs).toBeGreaterThanOrEqual(0);
        expect(result.isFullRebuild).toBe(true);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('handles modified files by replacing old symbols with new ones', () => {
      const callCount = { parse: 0 };
      const parser: SymbolParserLike = {
        isSupported(filePath: string): boolean {
          return filePath.endsWith('.ts');
        },
        parseFile(_filePath: string, content: string): SymbolDef[] {
          callCount.parse++;
          if (content.includes('VERSION_1')) {
            return [makeSymbol({ name: 'oldFunc' })];
          }
          if (content.includes('VERSION_2')) {
            return [makeSymbol({ name: 'newFunc' }), makeSymbol({ name: 'anotherFunc' })];
          }
          return [];
        },
      };

      const tmpDir = mkdtempSync(join(tmpdir(), 'rebuild-test-'));
      try {
        execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
        execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });
        writeFileSync(join(tmpDir, 'a.ts'), '// VERSION_1');
        execSync('git add . && git commit -m "init"', { cwd: tmpDir, stdio: 'pipe' });

        const rebuilder = new IncrementalRebuilder({ repoPath: tmpDir, extensions: ['.ts'] }, parser);
        rebuilder.rebuild(harness);

        let rows = harness.db.prepare('SELECT name FROM symbols ORDER BY name').all() as { name: string }[];
        expect(rows.map(r => r.name)).toEqual(['oldFunc']);

        // Modify file
        writeFileSync(join(tmpDir, 'a.ts'), '// VERSION_2');
        execSync('git add . && git commit -m "update"', { cwd: tmpDir, stdio: 'pipe' });

        const result = rebuilder.rebuild(harness);
        expect(result.symbolsRemoved).toBe(1); // oldFunc removed
        expect(result.symbolsAdded).toBe(2);   // newFunc + anotherFunc added

        rows = harness.db.prepare('SELECT name FROM symbols ORDER BY name').all() as { name: string }[];
        expect(rows.map(r => r.name)).toEqual(['anotherFunc', 'newFunc']);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('integration test (real git repo)', () => {
    it('full lifecycle: full rebuild → modify → delete', () => {
      const realParser = new SymbolParser();

      const tmpDir = mkdtempSync(join(tmpdir(), 'rebuild-int-'));
      try {
        // Setup git repo
        execSync('git init', { cwd: tmpDir, stdio: 'pipe' });
        execSync('git config user.email "test@test.com" && git config user.name "Test"', { cwd: tmpDir, stdio: 'pipe' });

        // Create initial files
        writeFileSync(join(tmpDir, 'math.ts'), `
export function add(a: number, b: number): number {
  return a + b;
}

export function subtract(a: number, b: number): number {
  return a - b;
}
`);
        writeFileSync(join(tmpDir, 'greet.ts'), `
export function greet(name: string): string {
  return \`Hello, \${name}\`;
}
`);
        writeFileSync(join(tmpDir, 'style.css'), '.foo { color: red; }');
        execSync('git add . && git commit -m "initial"', { cwd: tmpDir, stdio: 'pipe' });

        const rebuilder = new IncrementalRebuilder(
          { repoPath: tmpDir, extensions: ['.ts', '.tsx', '.js', '.jsx'] },
          realParser,
        );

        // Step 1: Full rebuild
        const r1 = rebuilder.rebuild(harness);
        expect(r1.isFullRebuild).toBe(true);
        expect(r1.filesIndexed).toBe(2); // math.ts + greet.ts, not style.css

        const allSymbols1 = harness.db.prepare('SELECT name, file_path FROM symbols ORDER BY name').all() as { name: string; file_path: string }[];
        const names1 = allSymbols1.map(r => r.name);
        expect(names1).toContain('add');
        expect(names1).toContain('subtract');
        expect(names1).toContain('greet');

        // Step 2: Modify math.ts (replace subtract with multiply)
        writeFileSync(join(tmpDir, 'math.ts'), `
export function add(a: number, b: number): number {
  return a + b;
}

export function multiply(a: number, b: number): number {
  return a * b;
}
`);
        execSync('git add . && git commit -m "replace subtract with multiply"', { cwd: tmpDir, stdio: 'pipe' });

        const r2 = rebuilder.rebuild(harness);
        expect(r2.isFullRebuild).toBe(false);
        expect(r2.filesChanged).toBe(1);
        expect(r2.filesIndexed).toBe(1);

        const allSymbols2 = harness.db.prepare('SELECT name FROM symbols ORDER BY name').all() as { name: string }[];
        const names2 = allSymbols2.map(r => r.name);
        expect(names2).toContain('add');
        expect(names2).toContain('multiply');
        expect(names2).not.toContain('subtract');
        expect(names2).toContain('greet'); // unchanged

        // Step 3: Delete greet.ts
        unlinkSync(join(tmpDir, 'greet.ts'));
        execSync('git add . && git commit -m "delete greet"', { cwd: tmpDir, stdio: 'pipe' });

        const r3 = rebuilder.rebuild(harness);
        expect(r3.isFullRebuild).toBe(false);
        expect(r3.filesChanged).toBe(1);
        expect(r3.symbolsRemoved).toBeGreaterThanOrEqual(1);

        const allSymbols3 = harness.db.prepare('SELECT name FROM symbols ORDER BY name').all() as { name: string }[];
        const names3 = allSymbols3.map(r => r.name);
        expect(names3).toContain('add');
        expect(names3).toContain('multiply');
        expect(names3).not.toContain('greet');
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
