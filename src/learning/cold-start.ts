import type { HarnessDb, SonaEngineLike } from '../shared/types.js';
import { NativeAccelerator } from '../sidecar/native-accelerator.js';
import { hashActivations } from '../shared/hash-embed.js';

/**
 * Cold-start seeder (ADR-003 Part 5).
 *
 * Seeds SONA with historical trajectory data (from ETL or research.db)
 * using a 0.7× confidence discount so real trajectories outweigh seeded
 * patterns within ~10-15 tasks.
 */

export const COLD_START_DISCOUNT = 0.7;

export interface SeedStep {
  readonly context: string;
  readonly action: string;
  readonly quality: number;
}

export interface SeedEntry {
  readonly taskDescription: string;
  readonly quality: number;
  readonly model?: string;
  readonly sessionId?: number;
  readonly steps?: ReadonlyArray<SeedStep>;
}

export interface ColdStartResult {
  readonly seededCount: number;
  readonly skippedCount: number;
  readonly durationMs: number;
  readonly patternsExtracted: number;
}

export class ColdStartSeeder {
  private readonly sonaEngine: SonaEngineLike | null;
  private readonly harnessDb: HarnessDb;

  constructor(accelerator: NativeAccelerator, harnessDb: HarnessDb, sharedEngine?: SonaEngineLike | null) {
    this.harnessDb = harnessDb;
    this.sonaEngine = sharedEngine ?? this.initSona(accelerator);
  }

  private initSona(accelerator: NativeAccelerator): SonaEngineLike | null {
    const sonaMod = accelerator.getNativeModule<{
      SonaEngine: new (dims: number) => SonaEngineLike;
    }>('sona');

    if (sonaMod?.SonaEngine) {
      try {
        return new sonaMod.SonaEngine(384);
      } catch {
        return null;
      }
    }
    return null;
  }

  /**
   * Returns true only when cold-start seeding is needed: no seeded rows
   * and no live trajectories exist. Checks each source explicitly to
   * avoid ambiguity between seeded and live data.
   */
  needsSeeding(): boolean {
    const row = this.harnessDb.db.prepare(
      `SELECT
        SUM(CASE WHEN source = 'seeded' THEN 1 ELSE 0 END) as seeded,
        SUM(CASE WHEN source = 'live'   THEN 1 ELSE 0 END) as live
       FROM sona_trajectories`
    ).get() as { seeded: number | null; live: number | null };
    // No seeding needed if we already have seeded data or live trajectories
    return (row.seeded ?? 0) === 0 && (row.live ?? 0) === 0;
  }

  /**
   * Seed SONA with historical entries, applying 0.7× confidence discount.
   * Records all entries to harness.db with source='seeded'.
   * Calls forceLearn() after seeding to extract initial patterns.
   */
  seed(entries: ReadonlyArray<SeedEntry>): ColdStartResult {
    const start = performance.now();
    let seededCount = 0;
    let skippedCount = 0;

    if (entries.length === 0) {
      return { seededCount: 0, skippedCount: 0, durationMs: 0, patternsExtracted: 0 };
    }

    const insertStmt = this.harnessDb.db.prepare(`
      INSERT INTO sona_trajectories (session_id, task_description, model, quality, outcome, source)
      VALUES (?, ?, ?, ?, 'success', 'seeded')
    `);

    // Use a transaction for atomic batch insert (ADR-001: atomic writes)
    const insertAll = this.harnessDb.db.transaction(() => {
      for (const entry of entries) {
        if (!entry.taskDescription) {
          skippedCount++;
          continue;
        }
        const discountedQuality = Math.max(0, Math.min(1, entry.quality * COLD_START_DISCOUNT));

        // Submit to SONA if available
        if (this.sonaEngine) {
          try {
            const activations = hashActivations(entry.taskDescription);
            const trajId = this.sonaEngine.beginTrajectory(activations);
            if (entry.steps && this.sonaEngine.addStep) {
              for (const step of entry.steps) {
                this.sonaEngine.addStep(trajId, {
                  context: step.context,
                  action: step.action,
                  quality: step.quality,
                });
              }
            }
            this.sonaEngine.endTrajectory(trajId, discountedQuality);
          } catch {
            // SONA failure is non-fatal
          }
        }

        // Always record to harness.db
        insertStmt.run(
          entry.sessionId ?? null,
          entry.taskDescription,
          entry.model ?? 'unknown',
          discountedQuality,
        );

        seededCount++;
      }
    });

    insertAll();

    // Extract initial patterns immediately (ADR-003: forceLearn after seeding)
    let patternsExtracted = 0;
    if (this.sonaEngine && seededCount > 0) {
      try {
        this.sonaEngine.forceLearn();
        patternsExtracted = this.sonaEngine.getPatterns().length;
      } catch {
        // Non-fatal — patterns will be extracted on next tick
      }
    }

    const durationMs = performance.now() - start;

    return { seededCount, skippedCount, durationMs, patternsExtracted };
  }
}
