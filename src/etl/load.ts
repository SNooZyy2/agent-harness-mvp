import type { TransformedTrajectory } from './transform.js';
import type { SeedEntry, SeedStep, ColdStartResult } from '../learning/cold-start.js';

/**
 * ETL Load (ADR-008 Part 7).
 *
 * Converts transformed trajectories into seed entries and feeds them
 * into the ColdStartSeeder on sidecar startup. Quality values pass
 * through without modification — the 0.7× confidence discount is
 * applied downstream by ColdStartSeeder.seed().
 */

export interface EtlLoaderDeps {
  readonly seeder: {
    needsSeeding(): boolean;
    seed(entries: ReadonlyArray<SeedEntry>): ColdStartResult;
  };
}

export interface LoadResult {
  readonly seededCount: number;
  readonly patternsExtracted: number;
  readonly durationMs: number;
  readonly skipped: boolean;
}

export class EtlLoader {
  private readonly seeder: EtlLoaderDeps['seeder'];

  constructor(deps: EtlLoaderDeps) {
    this.seeder = deps.seeder;
  }

  /**
   * Load transformed trajectories into SONA via the ColdStartSeeder.
   * No-ops if seeder reports no seeding needed (trajectories already exist)
   * or if the input list is empty.
   */
  load(trajectories: ReadonlyArray<TransformedTrajectory>): LoadResult {
    if (trajectories.length === 0) {
      return { seededCount: 0, patternsExtracted: 0, durationMs: 0, skipped: true };
    }

    if (!this.seeder.needsSeeding()) {
      return { seededCount: 0, patternsExtracted: 0, durationMs: 0, skipped: true };
    }

    const seedEntries: SeedEntry[] = trajectories.map(traj => ({
      taskDescription: traj.taskDescription,
      quality: Math.min(1, Math.max(0, traj.quality)),
      sessionId: traj.sessionId,
      steps: traj.steps.map((step): SeedStep => ({
        context: step.filePath,
        action: step.retroactiveAgentType,
        quality: Math.min(1, Math.max(0, step.weightedSeverity / 4.0)),
      })),
    }));

    const result = this.seeder.seed(seedEntries);

    return {
      seededCount: result.seededCount,
      patternsExtracted: result.patternsExtracted,
      durationMs: result.durationMs,
      skipped: false,
    };
  }
}
