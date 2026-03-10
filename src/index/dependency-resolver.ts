/**
 * ADR-006 Part 5: Auto-dependency population from imports.
 *
 * Resolves internal imports from the symbol_imports table to actual file paths
 * in the symbols table, then populates the file_dependencies table.
 */

import { dirname, join, normalize } from 'node:path';
import type { HarnessDb } from '../shared/types.js';

export interface ResolveResult {
  readonly resolved: number;
  readonly unresolved: number;
}

export interface DependencyResolverLike {
  resolveAndPopulate(db: HarnessDb): ResolveResult;
}

interface InternalImportRow {
  file_path: string;
  source_module: string;
}

/** Extensions to try when resolving a bare module specifier. */
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx'];
const INDEX_FILES = ['index.ts', 'index.tsx', 'index.js'];

export class DependencyResolver implements DependencyResolverLike {
  resolveAndPopulate(harness: HarnessDb): ResolveResult {
    // Get all indexed file paths for fast lookup
    const indexedFiles = new Set<string>();
    const symbolRows = harness.db
      .prepare('SELECT DISTINCT file_path FROM symbols')
      .all() as Array<{ file_path: string }>;
    for (const row of symbolRows) {
      indexedFiles.add(row.file_path);
    }

    // Get all internal imports
    const imports = harness.db
      .prepare('SELECT file_path, source_module FROM symbol_imports WHERE is_external = 0')
      .all() as InternalImportRow[];

    let resolved = 0;
    let unresolved = 0;

    const insertStmt = harness.db.prepare(
      `INSERT OR IGNORE INTO file_dependencies (source_path, target_path, relationship, evidence)
       VALUES (?, ?, 'imports', ?)`,
    );

    const transaction = harness.db.transaction(() => {
      // Clear existing import-based dependencies before repopulating
      harness.db.prepare("DELETE FROM file_dependencies WHERE relationship = 'imports'").run();

      for (const imp of imports) {
        const targetPath = this.resolveImport(imp.file_path, imp.source_module, indexedFiles);
        if (targetPath) {
          insertStmt.run(imp.file_path, targetPath, imp.source_module);
          resolved++;
        } else {
          unresolved++;
        }
      }
    });

    transaction();

    return { resolved, unresolved };
  }

  /**
   * Try to resolve a source_module specifier relative to the importing file's directory.
   * Returns the resolved file path if found in the indexed set, or null.
   */
  private resolveImport(
    importingFile: string,
    sourceModule: string,
    indexedFiles: ReadonlySet<string>,
  ): string | null {
    const dir = dirname(importingFile);
    // Strip .js/.jsx extension suffix (ESM convention: import './foo.js' → foo.ts)
    const strippedBase = this.stripJsExtension(sourceModule);

    // Resolve relative to importing file's directory
    const rawPath = join(dir, strippedBase);
    const basePath = normalize(rawPath);

    // Try direct file with each extension
    for (const ext of RESOLVE_EXTENSIONS) {
      const candidate = basePath + ext;
      if (indexedFiles.has(candidate)) {
        return candidate;
      }
    }

    // Try directory index files
    for (const indexFile of INDEX_FILES) {
      const candidate = join(basePath, indexFile);
      const normalized = normalize(candidate);
      if (indexedFiles.has(normalized)) {
        return normalized;
      }
    }

    return null;
  }

  /**
   * Strip .js or .jsx extension so we can try .ts/.tsx alternatives.
   */
  private stripJsExtension(module: string): string {
    if (module.endsWith('.js')) return module.slice(0, -3);
    if (module.endsWith('.jsx')) return module.slice(0, -4);
    return module;
  }
}
