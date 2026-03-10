import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DependencyGraphQuerier } from '../../src/routing/dependency-graph.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('DependencyGraphQuerier', () => {
  let db: HarnessDb;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dep-graph-test-'));
    db = openHarnessDb(path.join(dir, 'harness.db'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Seed file_dependencies for testing.
   * A -> B, A -> C, B -> D means:
   *   A imports B, A imports C, B imports D
   */
  function seedDependencies(deps: Array<{ source: string; target: string }>): void {
    const stmt = db.db.prepare(
      "INSERT OR IGNORE INTO file_dependencies (source_path, target_path, relationship) VALUES (?, ?, 'imports')"
    );
    for (const dep of deps) {
      stmt.run(dep.source, dep.target);
    }
  }

  describe('1-hop neighbors', () => {
    it('finds direct imports (outgoing) for a file', () => {
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
        { source: 'src/a.ts', target: 'src/c.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });

      const paths = result.relatedFiles.map(f => f.path);
      expect(paths).toContain('src/b.ts');
      expect(paths).toContain('src/c.ts');
    });

    it('finds reverse imports (incoming) for a file', () => {
      seedDependencies([
        { source: 'src/b.ts', target: 'src/a.ts' },
        { source: 'src/c.ts', target: 'src/a.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });

      const paths = result.relatedFiles.map(f => f.path);
      expect(paths).toContain('src/b.ts');
      expect(paths).toContain('src/c.ts');
    });

    it('returns "imports" relationship for outgoing edges', () => {
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });

      expect(result.relatedFiles).toHaveLength(1);
      expect(result.relatedFiles[0]!.relationship).toBe('imports');
    });

    it('returns "imported-by" relationship for incoming edges', () => {
      seedDependencies([
        { source: 'src/b.ts', target: 'src/a.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });

      expect(result.relatedFiles).toHaveLength(1);
      expect(result.relatedFiles[0]!.relationship).toBe('imported-by');
    });
  });

  describe('2-hop neighbors', () => {
    it('finds transitive dependencies at 2 hops', () => {
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
        { source: 'src/b.ts', target: 'src/d.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 2 });

      const paths = result.relatedFiles.map(f => f.path);
      expect(paths).toContain('src/b.ts');
      expect(paths).toContain('src/d.ts');
    });

    it('does not include 2-hop neighbors when maxHops is 1', () => {
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
        { source: 'src/b.ts', target: 'src/d.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });

      const paths = result.relatedFiles.map(f => f.path);
      expect(paths).toContain('src/b.ts');
      expect(paths).not.toContain('src/d.ts');
    });
  });

  describe('relevance ranking', () => {
    it('ranks files with more connections higher', () => {
      // B is imported by both A and C, D is only imported by A
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
        { source: 'src/c.ts', target: 'src/b.ts' },
        { source: 'src/a.ts', target: 'src/d.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts', 'src/c.ts'], { maxHops: 1 });

      const bEntry = result.relatedFiles.find(f => f.path === 'src/b.ts');
      const dEntry = result.relatedFiles.find(f => f.path === 'src/d.ts');
      expect(bEntry).toBeDefined();
      expect(dEntry).toBeDefined();
      expect(bEntry!.relevance).toBeGreaterThan(dEntry!.relevance);
    });

    it('1-hop neighbors rank higher than 2-hop neighbors', () => {
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
        { source: 'src/b.ts', target: 'src/d.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 2 });

      const bEntry = result.relatedFiles.find(f => f.path === 'src/b.ts');
      const dEntry = result.relatedFiles.find(f => f.path === 'src/d.ts');
      expect(bEntry).toBeDefined();
      expect(dEntry).toBeDefined();
      expect(bEntry!.relevance).toBeGreaterThan(dEntry!.relevance);
    });
  });

  describe('token budget truncation', () => {
    it('truncates related files list when maxResults is specified', () => {
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
        { source: 'src/a.ts', target: 'src/c.ts' },
        { source: 'src/a.ts', target: 'src/d.ts' },
        { source: 'src/a.ts', target: 'src/e.ts' },
        { source: 'src/a.ts', target: 'src/f.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1, maxResults: 3 });

      expect(result.relatedFiles).toHaveLength(3);
    });
  });

  describe('graceful degradation', () => {
    it('returns empty related files when graph is empty', () => {
      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });

      expect(result.relatedFiles).toEqual([]);
    });

    it('returns empty related files for nonexistent input files', () => {
      seedDependencies([
        { source: 'src/x.ts', target: 'src/y.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/nonexistent.ts'], { maxHops: 1 });

      expect(result.relatedFiles).toEqual([]);
    });

    it('does not include input files in results', () => {
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
        { source: 'src/b.ts', target: 'src/a.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });

      const paths = result.relatedFiles.map(f => f.path);
      expect(paths).not.toContain('src/a.ts');
      expect(paths).toContain('src/b.ts');
    });

    it('handles empty input file list', () => {
      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles([], { maxHops: 1 });

      expect(result.relatedFiles).toEqual([]);
    });
  });

  describe('NativeAccelerator integration (JS fallback)', () => {
    it('works without @ruvector/graph-node (JS fallback is the implementation)', () => {
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
      ]);

      // DependencyGraphQuerier always uses SQL — no native module needed
      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });

      expect(result.relatedFiles).toHaveLength(1);
      expect(result.relatedFiles[0]!.path).toBe('src/b.ts');
    });
  });

  describe('formatAsEnrichment', () => {
    it('formats related files as enrichment content string', () => {
      seedDependencies([
        { source: 'src/a.ts', target: 'src/b.ts' },
        { source: 'src/c.ts', target: 'src/a.ts' },
      ]);

      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });
      const content = querier.formatAsEnrichment(result);

      expect(content).toContain('src/b.ts');
      expect(content).toContain('src/c.ts');
    });

    it('returns empty string for empty results', () => {
      const querier = new DependencyGraphQuerier(db);
      const result = querier.getRelatedFiles([], { maxHops: 1 });
      const content = querier.formatAsEnrichment(result);

      expect(content).toBe('');
    });
  });
});
