/**
 * ADR-006 Part 3: Git-diff incremental rebuild on session start.
 *
 * Reads `last_indexed_commit` from the metadata table, runs
 * `git diff --name-only` to find changed files, and re-indexes
 * only those files. Falls back to full rebuild when the stored
 * commit is missing or the diff command fails.
 */

import { execSync, execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { getMetadata, setMetadata } from '../shared/metadata.js';
import type { HarnessDb } from '../shared/types.js';
import type { SymbolParserLike } from './symbol-parser.types.js';
import type { ImportExtractorLike } from './import-extractor.types.js';
import type { DependencyResolverLike } from './dependency-resolver.js';

export interface IncrementalRebuildConfig {
  readonly repoPath: string;
  readonly extensions: string[];
}

export interface RebuildResult {
  readonly filesChanged: number;
  readonly filesIndexed: number;
  readonly symbolsAdded: number;
  readonly symbolsRemoved: number;
  readonly importsAdded: number;
  readonly importsRemoved: number;
  readonly dependenciesResolved: number;
  readonly dependenciesUnresolved: number;
  readonly isFullRebuild: boolean;
  readonly durationMs: number;
}

const METADATA_KEY = 'last_indexed_commit';

export class IncrementalRebuilder {
  private readonly config: IncrementalRebuildConfig;
  private readonly parser: SymbolParserLike;
  private readonly importExtractor: ImportExtractorLike | null;
  private readonly dependencyResolver: DependencyResolverLike | null;

  constructor(
    config: IncrementalRebuildConfig,
    parser: SymbolParserLike,
    importExtractor?: ImportExtractorLike,
    dependencyResolver?: DependencyResolverLike,
  ) {
    this.config = config;
    this.parser = parser;
    this.importExtractor = importExtractor ?? null;
    this.dependencyResolver = dependencyResolver ?? null;
  }

  rebuild(harness: HarnessDb): RebuildResult {
    const start = Date.now();
    const lastCommit = getMetadata(harness, METADATA_KEY);
    const headCommit = this.getHeadCommit();

    if (!headCommit) {
      // Not a git repo or no commits — nothing to index
      return {
        filesChanged: 0,
        filesIndexed: 0,
        symbolsAdded: 0,
        symbolsRemoved: 0,
        importsAdded: 0,
        importsRemoved: 0,
        dependenciesResolved: 0,
        dependenciesUnresolved: 0,
        isFullRebuild: true,
        durationMs: Date.now() - start,
      };
    }

    // If same commit, nothing changed
    if (lastCommit === headCommit) {
      return {
        filesChanged: 0,
        filesIndexed: 0,
        symbolsAdded: 0,
        symbolsRemoved: 0,
        importsAdded: 0,
        importsRemoved: 0,
        dependenciesResolved: 0,
        dependenciesUnresolved: 0,
        isFullRebuild: false,
        durationMs: Date.now() - start,
      };
    }

    let changedFiles: string[] | null = null;

    if (lastCommit) {
      changedFiles = this.getChangedFiles(lastCommit, headCommit);
    }

    let baseResult: Omit<RebuildResult, 'dependenciesResolved' | 'dependenciesUnresolved'>;
    if (changedFiles === null) {
      // No last commit or git diff failed → full rebuild
      baseResult = this.fullRebuild(harness, headCommit, start);
    } else {
      baseResult = this.incrementalRebuild(harness, changedFiles, headCommit, start);
    }

    // Run dependency resolution after indexing
    let depResolved = 0;
    let depUnresolved = 0;
    if (this.dependencyResolver) {
      const depResult = this.dependencyResolver.resolveAndPopulate(harness);
      depResolved = depResult.resolved;
      depUnresolved = depResult.unresolved;
    }

    return {
      ...baseResult,
      dependenciesResolved: depResolved,
      dependenciesUnresolved: depUnresolved,
      durationMs: Date.now() - start,
    };
  }

  private fullRebuild(harness: HarnessDb, headCommit: string, start: number): Omit<RebuildResult, 'dependenciesResolved' | 'dependenciesUnresolved'> {
    const allFiles = this.getAllSupportedFiles();
    let symbolsAdded = 0;
    let symbolsRemoved = 0;
    let importsAdded = 0;
    let importsRemoved = 0;

    const transaction = harness.db.transaction(() => {
      // Delete all existing symbols
      const deleteResult = harness.db.prepare('DELETE FROM symbols').run();
      symbolsRemoved = deleteResult.changes;

      // Delete all existing imports
      const deleteImports = harness.db.prepare('DELETE FROM symbol_imports').run();
      importsRemoved = deleteImports.changes;

      for (const filePath of allFiles) {
        const result = this.indexFile(harness, filePath);
        symbolsAdded += result.symbols;
        importsAdded += result.imports;
      }

      setMetadata(harness, METADATA_KEY, headCommit);
    });

    transaction();

    return {
      filesChanged: allFiles.length,
      filesIndexed: allFiles.length,
      symbolsAdded,
      symbolsRemoved,
      importsAdded,
      importsRemoved,
      isFullRebuild: true,
      durationMs: Date.now() - start,
    };
  }

  private incrementalRebuild(
    harness: HarnessDb,
    changedFiles: string[],
    headCommit: string,
    start: number,
  ): Omit<RebuildResult, 'dependenciesResolved' | 'dependenciesUnresolved'> {
    // Filter to supported extensions
    const supportedFiles = changedFiles.filter(f => this.isSupportedExtension(f));
    let symbolsAdded = 0;
    let symbolsRemoved = 0;
    let importsAdded = 0;
    let importsRemoved = 0;
    let filesIndexed = 0;

    const transaction = harness.db.transaction(() => {
      for (const relativePath of supportedFiles) {
        const absolutePath = join(this.config.repoPath, relativePath);

        // Remove old symbols for this file
        const deleteResult = harness.db
          .prepare('DELETE FROM symbols WHERE file_path = ?')
          .run(relativePath);
        symbolsRemoved += deleteResult.changes;

        // Remove old imports for this file
        const deleteImportsResult = harness.db
          .prepare('DELETE FROM symbol_imports WHERE file_path = ?')
          .run(relativePath);
        importsRemoved += deleteImportsResult.changes;

        // If file still exists, re-index it
        if (existsSync(absolutePath)) {
          const result = this.indexFile(harness, relativePath);
          symbolsAdded += result.symbols;
          importsAdded += result.imports;
          filesIndexed++;
        }
      }

      setMetadata(harness, METADATA_KEY, headCommit);
    });

    transaction();

    return {
      filesChanged: supportedFiles.length,
      filesIndexed,
      symbolsAdded,
      symbolsRemoved,
      importsAdded,
      importsRemoved,
      isFullRebuild: false,
      durationMs: Date.now() - start,
    };
  }

  /**
   * Parse a single file and insert its symbols and imports into the DB.
   * Returns the number of symbols and imports inserted.
   */
  private indexFile(harness: HarnessDb, relativePath: string): { symbols: number; imports: number } {
    const absolutePath = join(this.config.repoPath, relativePath);
    let content: string;
    try {
      content = readFileSync(absolutePath, 'utf-8');
    } catch {
      return { symbols: 0, imports: 0 };
    }

    // Insert symbols
    const symbols = this.parser.parseFile(relativePath, content);
    const symStmt = harness.db.prepare(
      `INSERT OR IGNORE INTO symbols (file_path, name, qualified_name, kind, line_start, line_end, signature, parent_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const sym of symbols) {
      symStmt.run(
        relativePath,
        sym.name,
        sym.qualifiedName,
        sym.kind,
        sym.lineStart,
        sym.lineEnd,
        sym.signature,
        sym.parentName,
      );
    }

    // Insert imports (if extractor is available)
    let importCount = 0;
    if (this.importExtractor) {
      const imports = this.importExtractor.extractImports(relativePath, content);
      const impStmt = harness.db.prepare(
        `INSERT OR IGNORE INTO symbol_imports (file_path, imported_name, source_module, is_external, line_number, is_default, is_namespace)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const imp of imports) {
        impStmt.run(
          relativePath,
          imp.importedName,
          imp.sourceModule,
          imp.isExternal ? 1 : 0,
          imp.lineNumber,
          imp.isDefault ? 1 : 0,
          imp.isNamespace ? 1 : 0,
        );
      }
      importCount = imports.length;
    }

    return { symbols: symbols.length, imports: importCount };
  }

  private getHeadCommit(): string | null {
    try {
      return execSync('git rev-parse HEAD', {
        cwd: this.config.repoPath,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
    } catch {
      return null;
    }
  }

  /**
   * Validate that a string looks like a hex commit SHA (short or full).
   * Prevents command injection via malicious commit references.
   */
  private static isValidCommitSha(value: string): boolean {
    return /^[0-9a-fA-F]{4,40}$/.test(value);
  }

  private getChangedFiles(fromCommit: string, toCommit: string): string[] | null {
    // Sanitize commit SHAs to prevent command injection
    if (!IncrementalRebuilder.isValidCommitSha(fromCommit) ||
        !IncrementalRebuilder.isValidCommitSha(toCommit)) {
      return null;
    }

    try {
      const output = execFileSync(
        'git',
        ['diff', '--name-only', `${fromCommit}..${toCommit}`],
        {
          cwd: this.config.repoPath,
          encoding: 'utf-8',
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      ).trim();

      if (!output) return [];
      return output.split('\n').filter(line => line.length > 0);
    } catch {
      // git diff failed (shallow clone, GC'd commit, etc.) → signal full rebuild
      return null;
    }
  }

  private getAllSupportedFiles(): string[] {
    try {
      const output = execSync('git ls-files', {
        cwd: this.config.repoPath,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();

      if (!output) return [];
      return output
        .split('\n')
        .filter(f => f.length > 0 && this.isSupportedExtension(f));
    } catch {
      return [];
    }
  }

  private isSupportedExtension(filePath: string): boolean {
    const ext = extname(filePath).toLowerCase();
    return this.config.extensions.includes(ext);
  }
}
