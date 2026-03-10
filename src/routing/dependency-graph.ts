/**
 * ADR-004 D12 / ADR-006: Dependency graph querier for routing enrichment.
 *
 * Queries file_dependencies (populated by DependencyResolver from ADR-006 Part 5)
 * to find files related to a set of task files. Returns ranked related files
 * for inclusion in the routing enrichment pipeline.
 *
 * JS fallback implementation using pure SQL against harness.db.
 * Native @ruvector/graph-node is the optimization target (not installed).
 */

import type { HarnessDb } from '../shared/types.js';

export interface RelatedFile {
  readonly path: string;
  readonly relevance: number;
  readonly relationship: string;
}

export interface DependencyGraphResult {
  readonly relatedFiles: readonly RelatedFile[];
}

export interface DependencyGraphQueryOptions {
  readonly maxHops: number;
  readonly maxResults?: number;
}

export interface DependencyGraphLike {
  getRelatedFiles(
    taskFiles: readonly string[],
    options: DependencyGraphQueryOptions,
  ): DependencyGraphResult;
  formatAsEnrichment(result: DependencyGraphResult): string;
}

interface NeighborEntry {
  path: string;
  relationship: string;
  hop: number;
  connectionCount: number;
}

/**
 * DependencyGraphQuerier — pure SQL implementation against file_dependencies table.
 * Finds 1-hop and 2-hop neighbors of a set of files and ranks by relevance.
 */
export class DependencyGraphQuerier implements DependencyGraphLike {
  private readonly db: HarnessDb;

  constructor(db: HarnessDb) {
    this.db = db;
  }

  getRelatedFiles(
    taskFiles: readonly string[],
    options: DependencyGraphQueryOptions,
  ): DependencyGraphResult {
    if (taskFiles.length === 0 || options.maxHops < 1) {
      return { relatedFiles: [] };
    }

    const inputSet = new Set(taskFiles);
    const neighborMap = new Map<string, NeighborEntry>();

    // 1-hop: direct outgoing (file imports target)
    this.queryDirectNeighbors(taskFiles, 'outgoing', 1, neighborMap);
    // 1-hop: direct incoming (other files import this file)
    this.queryDirectNeighbors(taskFiles, 'incoming', 1, neighborMap);

    if (options.maxHops >= 2) {
      // Collect 1-hop paths to use as seeds for 2-hop
      const hop1Paths = [...neighborMap.keys()].filter(p => !inputSet.has(p));

      if (hop1Paths.length > 0) {
        this.queryDirectNeighbors(hop1Paths, 'outgoing', 2, neighborMap);
        this.queryDirectNeighbors(hop1Paths, 'incoming', 2, neighborMap);
      }
    }

    // Remove input files from results
    for (const f of inputSet) {
      neighborMap.delete(f);
    }

    // Convert to array and compute relevance scores
    const entries = [...neighborMap.values()];
    const relatedFiles = entries
      .map(entry => ({
        path: entry.path,
        relevance: this.computeRelevance(entry),
        relationship: entry.relationship,
      }))
      .sort((a, b) => b.relevance - a.relevance);

    const maxResults = options.maxResults ?? relatedFiles.length;
    return { relatedFiles: relatedFiles.slice(0, maxResults) };
  }

  formatAsEnrichment(result: DependencyGraphResult): string {
    if (result.relatedFiles.length === 0) return '';

    const lines = result.relatedFiles.map(f =>
      `${f.path} (${f.relationship}, relevance=${f.relevance.toFixed(2)})`
    );
    return lines.join('\n');
  }

  private queryDirectNeighbors(
    files: readonly string[],
    direction: 'outgoing' | 'incoming',
    hop: number,
    neighborMap: Map<string, NeighborEntry>,
  ): void {
    if (files.length === 0) return;

    // SQLite has a 999-variable limit; chunk the array to stay under it
    const SQLITE_VAR_LIMIT = 999;
    const allRows: Array<{ neighbor: string; rel: string }> = [];
    for (let offset = 0; offset < files.length; offset += SQLITE_VAR_LIMIT) {
      const chunk = files.slice(offset, offset + SQLITE_VAR_LIMIT);
      const placeholders = chunk.map(() => '?').join(',');
      const query = direction === 'outgoing'
        ? `SELECT target_path AS neighbor, 'imports' AS rel FROM file_dependencies WHERE source_path IN (${placeholders})`
        : `SELECT source_path AS neighbor, 'imported-by' AS rel FROM file_dependencies WHERE target_path IN (${placeholders})`;
      const rows = this.db.db.prepare(query).all(...chunk) as Array<{ neighbor: string; rel: string }>;
      allRows.push(...rows);
    }

    const rows = allRows;

    for (const row of rows) {
      const existing = neighborMap.get(row.neighbor);
      if (existing) {
        // Accumulate connection count, keep the closest hop
        existing.connectionCount++;
        if (hop < existing.hop) {
          neighborMap.set(row.neighbor, {
            ...existing,
            hop,
            relationship: row.rel,
          });
        }
      } else {
        neighborMap.set(row.neighbor, {
          path: row.neighbor,
          relationship: row.rel,
          hop,
          connectionCount: 1,
        });
      }
    }
  }

  /**
   * Compute relevance score for a neighbor.
   * - More connections = higher score
   * - Closer hops = higher score (1-hop gets 1.0 base, 2-hop gets 0.5 base)
   */
  private computeRelevance(entry: NeighborEntry): number {
    const hopMultiplier = entry.hop === 1 ? 1.0 : 0.5;
    // Base score from hop distance, boosted by connection count
    return hopMultiplier * (1 + Math.log2(entry.connectionCount));
  }
}
