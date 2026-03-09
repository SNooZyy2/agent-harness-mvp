import type { HarnessDb } from '../shared/types.js';
import type { HarnessRouter } from '../routing/router.js';

/**
 * PatternRegistrar (ADR-003 Part 7).
 *
 * Connects learning to routing: takes SONA-learned pattern centroids
 * and registers them as router intent vectors. This is the bridge
 * that makes learning influence future routing decisions.
 *
 * Patterns below the confidence threshold (0.6, per ADR-003 §Router-2)
 * are skipped — they haven't accumulated enough evidence.
 */

const MIN_CONFIDENCE = 0.6;

export interface LearnedPattern {
  readonly patternId: number;
  readonly centroid: Float32Array;
  readonly confidence: number;
  readonly label: string;
  readonly memberCount: number;
  readonly avgQuality: number;
}

export interface RegistrationResult {
  readonly registered: number;
  readonly skipped: number;
}

export class PatternRegistrar {
  private readonly router: HarnessRouter;
  private readonly harnessDb: HarnessDb;

  constructor(router: HarnessRouter, harnessDb: HarnessDb) {
    this.router = router;
    this.harnessDb = harnessDb;
  }

  /**
   * Register pattern centroids as router intents and persist to harness.db.
   * Patterns with confidence < 0.6 are skipped.
   * Existing patterns are updated (upsert by pattern_id).
   */
  registerPatterns(patterns: ReadonlyArray<LearnedPattern>): RegistrationResult {
    let registered = 0;
    let skipped = 0;

    const upsertStmt = this.harnessDb.db.prepare(`
      INSERT INTO sona_patterns (pattern_id, centroid, confidence, label, member_count, avg_quality, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(pattern_id) DO UPDATE SET
        centroid = excluded.centroid,
        confidence = excluded.confidence,
        label = excluded.label,
        member_count = excluded.member_count,
        avg_quality = excluded.avg_quality,
        updated_at = datetime('now')
    `);

    const registerAll = this.harnessDb.db.transaction(() => {
      for (const pattern of patterns) {
        if (pattern.confidence < MIN_CONFIDENCE) {
          skipped++;
          continue;
        }

        // Register in router's HNSW index
        this.router.addIntent(pattern.label, pattern.centroid);

        // Persist to harness.db
        const centroidBlob = Buffer.from(pattern.centroid.buffer);
        upsertStmt.run(
          pattern.patternId,
          centroidBlob,
          pattern.confidence,
          pattern.label,
          pattern.memberCount,
          pattern.avgQuality,
        );

        registered++;
      }
    });

    registerAll();

    return { registered, skipped };
  }
}
