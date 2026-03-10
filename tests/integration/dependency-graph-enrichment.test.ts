import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DependencyGraphQuerier } from '../../src/routing/dependency-graph.js';
import { TokenBudget, type BudgetSlot } from '../../src/budget/token-ceiling.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('Dependency graph enrichment integration', () => {
  let db: HarnessDb;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dep-enrich-test-'));
    db = openHarnessDb(path.join(dir, 'harness.db'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function seedDependencies(deps: Array<{ source: string; target: string }>): void {
    const stmt = db.db.prepare(
      "INSERT OR IGNORE INTO file_dependencies (source_path, target_path, relationship) VALUES (?, ?, 'imports')"
    );
    for (const dep of deps) {
      stmt.run(dep.source, dep.target);
    }
  }

  it('task touching connected module gets richer context than isolated file', () => {
    // Connected module: src/routing/router.ts imports shared/types.ts, shared/db.ts
    seedDependencies([
      { source: 'src/routing/router.ts', target: 'src/shared/types.ts' },
      { source: 'src/routing/router.ts', target: 'src/shared/db.ts' },
      { source: 'src/sidecar/server.ts', target: 'src/routing/router.ts' },
    ]);

    const querier = new DependencyGraphQuerier(db);

    // Connected file gets multiple related files
    const connected = querier.getRelatedFiles(['src/routing/router.ts'], { maxHops: 1 });
    const connectedContent = querier.formatAsEnrichment(connected);

    // Isolated file with no dependencies
    const isolated = querier.getRelatedFiles(['src/isolated.ts'], { maxHops: 1 });
    const isolatedContent = querier.formatAsEnrichment(isolated);

    expect(connected.relatedFiles.length).toBeGreaterThan(0);
    expect(isolated.relatedFiles.length).toBe(0);
    expect(connectedContent.length).toBeGreaterThan(isolatedContent.length);
  });

  it('enrichment integrates with TokenBudget assembly', () => {
    seedDependencies([
      { source: 'src/a.ts', target: 'src/b.ts' },
      { source: 'src/a.ts', target: 'src/c.ts' },
    ]);

    const querier = new DependencyGraphQuerier(db);
    const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });
    const content = querier.formatAsEnrichment(result);

    const budget = new TokenBudget();
    const slots: BudgetSlot[] = [
      { priority: 4, tag: 'DEPS', content, maxTokens: 200 },
      { priority: 6, tag: 'ROUTING', content: 'model=sonnet confidence=0.5', maxTokens: 100 },
    ];

    const assembled = budget.assemble(slots);
    const depSection = assembled.sections.find(s => s.tag === 'DEPS');
    expect(depSection).toBeDefined();
    expect(depSection!.content).toContain('src/b.ts');
    expect(assembled.totalTokens).toBeLessThanOrEqual(budget.ceiling);
  });

  it('dependency enrichment is dropped when budget is tight', () => {
    seedDependencies([
      { source: 'src/a.ts', target: 'src/b.ts' },
    ]);

    const querier = new DependencyGraphQuerier(db);
    const result = querier.getRelatedFiles(['src/a.ts'], { maxHops: 1 });
    const content = querier.formatAsEnrichment(result);

    const budget = new TokenBudget();
    // Fill the budget with higher-priority content, making DEPS get dropped
    // TokenBudget ceiling is 1000 tokens. Content is truncated to slot maxTokens.
    // Use multiple high-priority slots to exhaust the budget.
    const largeContent1 = 'x'.repeat(2000); // maxTokens=500 -> 500 tokens
    const largeContent2 = 'y'.repeat(2000); // maxTokens=500 -> 500 tokens
    const slots: BudgetSlot[] = [
      { priority: 1, tag: 'CRITICAL1', content: largeContent1, maxTokens: 500 },
      { priority: 2, tag: 'CRITICAL2', content: largeContent2, maxTokens: 500 },
      { priority: 4, tag: 'DEPS', content, maxTokens: 200 },
    ];

    const assembled = budget.assemble(slots);
    const depSection = assembled.sections.find(s => s.tag === 'DEPS');
    expect(depSection).toBeUndefined();
    expect(assembled.droppedPriorities).toContain(4);
  });
});
