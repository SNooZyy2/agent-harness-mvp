import type { HarnessDb } from '../shared/types.js';

/**
 * Shadow accuracy report — computes accuracy metrics for shadow mode decisions (ADR-002 Part 8).
 * Shadow decisions are routing_decisions where is_shadow = 1.
 * A decision is "correct" when recommended_model matches actual_model (no divergence).
 */

export interface TierAccuracy {
  readonly total: number;
  readonly correct: number;
  readonly accuracy: number;
}

export interface ShadowAccuracyReport {
  readonly totalShadowDecisions: number;
  readonly correctDecisions: number;
  readonly accuracy: number;
  readonly perTier: Record<string, TierAccuracy>;
}

export function getShadowAccuracyReport(harnessDb: HarnessDb): ShadowAccuracyReport {
  // Overall shadow decision counts
  const overallRow = harnessDb.db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN diverged = 0 THEN 1 ELSE 0 END) as correct
    FROM routing_decisions
    WHERE is_shadow = 1
  `).get() as { total: number; correct: number };

  const total = overallRow.total ?? 0;
  const correct = overallRow.correct ?? 0;

  // Per-tier breakdown (keyed by recommended_model)
  const tierRows = harnessDb.db.prepare(`
    SELECT
      recommended_model,
      COUNT(*) as total,
      SUM(CASE WHEN diverged = 0 THEN 1 ELSE 0 END) as correct
    FROM routing_decisions
    WHERE is_shadow = 1
    GROUP BY recommended_model
  `).all() as Array<{ recommended_model: string; total: number; correct: number }>;

  const perTier: Record<string, TierAccuracy> = {};
  for (const row of tierRows) {
    perTier[row.recommended_model] = {
      total: row.total,
      correct: row.correct,
      accuracy: row.total > 0 ? Math.round((row.correct / row.total) * 1000) / 1000 : 0,
    };
  }

  return {
    totalShadowDecisions: total,
    correctDecisions: correct,
    accuracy: total > 0 ? Math.round((correct / total) * 1000) / 1000 : 0,
    perTier,
  };
}
