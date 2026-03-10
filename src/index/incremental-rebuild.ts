/**
 * ADR-006 Part 3: Git-diff incremental rebuild on session start.
 *
 * Reads `last_indexed_commit` from the metadata table, runs
 * `git diff --name-only` to find changed files, and re-indexes
 * only those files. Falls back to full rebuild when the stored
 * commit is missing or the diff command fails.
 */

import { execSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { getMetadata, setMetadata } from '../shared/metadata.js';
import type { HarnessDb } from '../shared/types.js';
import type { SymbolParserLike } from './symbol-parser.types.js';

export interface IncrementalRebuildConfig {
  readonly repoPath: string;
  readonly extensions: string[];
}

export interface RebuildResult {
  readonly filesChanged: number;
  readonly filesIndexed: number;
  readonly symbolsAdded: number;
  readonly symbolsRemoved: number;
  readonly isFullRebuild: boolean;
  readonly durationMs: number;
}

const METADATA_KEY = 'last_indexed_commit';

export class IncrementalRebuilder {
  private readonly config: IncrementalRebuildConfig;
  private readonly parser: SymbolParserLike;

  constructor(config: IncrementalRebuildConfig, parser: SymbolParserLike) {
    this.config = config;
    this.parser = parser;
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
        isFullRebuild: false,
        durationMs: Date.now() - start,
      };
    }

    let changedFiles: string[] | null = null;

    if (lastCommit) {
      changedFiles = this.getChangedFiles(lastCommit, headCommit);
    }

    let result: RebuildResult;
    if (changedFiles === null) {
      // No last commit or git diff failed → full rebuild
      result = this.fullRebuild(harness, headCommit, start);
    } else {
      result = this.incrementalRebuild(harness, changedFiles, headCommit, start);
    }

    return result;
  }

  private fullRebuild(harness: HarnessDb, headCommit: string, start: number): RebuildResult {
    const allFiles = this.getAllSupportedFiles();
    let symbolsAdded = 0;
    let symbolsRemoved = 0;

    const transaction = harness.db.transaction(() => {
      // Delete all existing symbols
      const deleteResult = harness.db.prepare('DELETE FROM symbols').run();
      symbolsRemoved = deleteResult.changes;

      for (const filePath of allFiles) {
        symbolsAdded += this.indexFile(harness, filePath);
      }

      setMetadata(harness, METADATA_KEY, headCommit);
    });

    transaction();

    return {
      filesChanged: allFiles.length,
      filesIndexed: allFiles.length,
      symbolsAdded,
      symbolsRemoved,
      isFullRebuild: true,
      durationMs: Date.now() - start,
    };
  }

  private incrementalRebuild(
    harness: HarnessDb,
    changedFiles: string[],
    headCommit: string,
    start: number,
  ): RebuildResult {
    // Filter to supported extensions
    const supportedFiles = changedFiles.filter(f => this.isSupportedExtension(f));
    let symbolsAdded = 0;
    let symbolsRemoved = 0;
    let filesIndexed = 0;

    const transaction = harness.db.transaction(() => {
      for (const relativePath of supportedFiles) {
        const absolutePath = join(this.config.repoPath, relativePath);

        // Remove old symbols for this file
        const deleteResult = harness.db
          .prepare('DELETE FROM symbols WHERE file_path = ?')
          .run(relativePath);
        symbolsRemoved += deleteResult.changes;

        // If file still exists, re-index it
        if (existsSync(absolutePath)) {
          const added = this.indexFile(harness, relativePath);
          symbolsAdded += added;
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
      isFullRebuild: false,
      durationMs: Date.now() - start,
    };
  }

  /**
   * Parse a single file and insert its symbols into the DB.
   * Returns the number of symbols inserted.
   */
  private indexFile(harness: HarnessDb, relativePath: string): number {
    const absolutePath = join(this.config.repoPath, relativePath);
    let content: string;
    try {
      content = readFileSync(absolutePath, 'utf-8');
    } catch {
      return 0;
    }

    const symbols = this.parser.parseFile(relativePath, content);
    const stmt = harness.db.prepare(
      `INSERT OR REPLACE INTO symbols (file_path, name, qualified_name, kind, line_start, line_end, signature, parent_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const sym of symbols) {
      stmt.run(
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

    return symbols.length;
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

  private getChangedFiles(fromCommit: string, toCommit: string): string[] | null {
    try {
      const output = execSync(`git diff --name-only ${fromCommit}..${toCommit}`, {
        cwd: this.config.repoPath,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();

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
