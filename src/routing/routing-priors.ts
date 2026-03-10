import type { HarnessDb } from '../shared/types.js';

/**
 * RoutingPriorUpdater (ADR-004 Part 9).
 *
 * Recomputes routing priors from divergence data. When Claude consistently
 * overrides routing for a category (>50% over 20+ observations), the
 * updater recommends adjusting the router's priors for that category.
 *
 * This implements the divergence learning loop from ADR-004 §D11:
 * "If Claude consistently overrides for a category, update the router's
 * priors — Claude may have better judgment for that category."
 */

const MIN_OBSERVATIONS = 20;
const CLAUDE_WIN_THRESHOLD = 0.5;

export interface CategoryStats {
  readonly category: string;
  readonly totalObservations: number;
  readonly routerWins: number;
  readonly claudeWins: number;
  readonly avgRouterQuality: number;
  readonly avgClaudeQuality: number;
}

export interface PriorAdjustment {
  readonly category: string;
  readonly suggestedModel: string;
  readonly claudeWinRate: number;
  readonly qualityDelta: number;
}

export class RoutingPriorUpdater {
  private readonly harnessDb: HarnessDb;
  // Track last-computed observation count per category to detect when a new
  // batch of 20 has accumulated (ADR-004 D11: recompute every 20 observations).
  private readonly lastComputedAt = new Map<string, number>();

  constructor(harnessDb: HarnessDb) {
    this.harnessDb = harnessDb;
  }

  /**
   * Auto-trigger check: query DB for per-category observation counts and
   * recompute adjustments for any category that has accumulated 20 new
   * observations since last computation. Persists across sidecar restarts
   * because it reads from DB, not in-memory counters.
   *
   * Called from the /learn handler after recording a divergence observation.
   * Returns adjustments only for categories that crossed a 20-boundary.
   */
  checkAndRecompute(): PriorAdjustment[] {
    try {
      const rows = this.harnessDb.db.prepare(`
        SELECT task_category, COUNT(*) as cnt
        FROM routing_divergences
        WHERE task_category != ''
        GROUP BY task_category
      `).all() as Array<{ task_category: string; cnt: number }>;

      let needsRecompute = false;
      for (const row of rows) {
        const lastAt = this.lastComputedAt.get(row.task_category) ?? 0;
        // Trigger when count crosses the next multiple of 20
        if (Math.floor(row.cnt / MIN_OBSERVATIONS) > Math.floor(lastAt / MIN_OBSERVATIONS)) {
          needsRecompute = true;
          this.lastComputedAt.set(row.task_category, row.cnt);
        }
      }

      if (!needsRecompute) return [];
      return this.computeAdjustments();
    } catch {
      return [];
    }
  }

  /**
   * Get divergence stats for a specific task category.
   * Returns null on missing category or DB error (fail-open per ADR-007 F20).
   */
  getCategoryStats(category: string): CategoryStats | null {
    try {
      const row = this.harnessDb.db.prepare(`
        SELECT
          task_category,
          COUNT(*) as total,
          COUNT(*) FILTER (WHERE recommended_model = actual_model AND outcome = 'success') as router_wins,
          COUNT(*) FILTER (WHERE recommended_model != actual_model AND outcome = 'success') as claude_wins,
          AVG(CASE WHEN recommended_model = actual_model THEN quality ELSE NULL END) as avg_router_quality,
          AVG(CASE WHEN recommended_model != actual_model THEN quality ELSE NULL END) as avg_claude_quality
        FROM routing_divergences
        WHERE task_category = ?
        GROUP BY task_category
      `).get(category) as {
        task_category: string;
        total: number;
        router_wins: number;
        claude_wins: number;
        avg_router_quality: number | null;
        avg_claude_quality: number | null;
      } | undefined;

      if (!row) return null;

      return {
        category: row.task_category,
        totalObservations: row.total,
        routerWins: row.router_wins,
        claudeWins: row.claude_wins,
        avgRouterQuality: row.avg_router_quality ?? 0,
        avgClaudeQuality: row.avg_claude_quality ?? 0,
      };
    } catch {
      return null;
    }
  }

  /**
   * Compute prior adjustments for all categories with sufficient data.
   * Returns adjustments only where Claude's overrides are both frequent
   * (>50%) and produce better quality outcomes (qualityDelta > 0).
   * Returns empty array on DB error (fail-open per ADR-007 F20).
   */
  computeAdjustments(): PriorAdjustment[] {
    try {
      const rows = this.harnessDb.db.prepare(`
        SELECT
          task_category,
          COUNT(*) as total,
          COUNT(*) FILTER (WHERE recommended_model = actual_model AND outcome = 'success') as router_wins,
          COUNT(*) FILTER (WHERE recommended_model != actual_model AND outcome = 'success') as claude_wins,
          AVG(CASE WHEN recommended_model = actual_model THEN quality ELSE NULL END) as avg_router_quality,
          AVG(CASE WHEN recommended_model != actual_model THEN quality ELSE NULL END) as avg_claude_quality
        FROM routing_divergences
        WHERE task_category != ''
        GROUP BY task_category
        HAVING COUNT(*) >= ?
      `).all(MIN_OBSERVATIONS) as Array<{
        task_category: string;
        total: number;
        router_wins: number;
        claude_wins: number;
        avg_router_quality: number | null;
        avg_claude_quality: number | null;
      }>;

      const adjustments: PriorAdjustment[] = [];

      for (const row of rows) {
        const claudeWinRate = row.claude_wins / row.total;

        if (claudeWinRate <= CLAUDE_WIN_THRESHOLD) continue;

        const avgRouterQuality = row.avg_router_quality ?? 0;
        const avgClaudeQuality = row.avg_claude_quality ?? 0;
        const qualityDelta = avgClaudeQuality - avgRouterQuality;

        // Only adjust when Claude's overrides produce better quality
        if (qualityDelta <= 0) continue;

        // Find the most commonly used override model
        const preferredModel = this.harnessDb.db.prepare(`
          SELECT actual_model, COUNT(*) as cnt
          FROM routing_divergences
          WHERE task_category = ? AND recommended_model != actual_model AND outcome = 'success'
          GROUP BY actual_model
          ORDER BY cnt DESC
          LIMIT 1
        `).get(row.task_category) as { actual_model: string; cnt: number } | undefined;

        if (!preferredModel) continue;

        adjustments.push({
          category: row.task_category,
          suggestedModel: preferredModel.actual_model,
          claudeWinRate,
          qualityDelta,
        });
      }

      return adjustments;
    } catch {
      return [];
    }
  }
}
