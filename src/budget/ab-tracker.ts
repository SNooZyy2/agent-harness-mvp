import type { HarnessDb } from '../shared/types.js';

/**
 * A/B Tracker — Tier 3 A/B testing framework (ADR-008).
 *
 * Tracks two populations: learned (90%) and baseline (10%).
 * Piggybacks on AccuracyGatedBreaker's 10% baseline probe rate.
 * Sliding window accuracy per population, computes delta.
 */

const DEFAULT_BASELINE_RATE = 0.10;
const DEFAULT_WINDOW_SIZE = 50;

export type ABPopulation = 'learned' | 'baseline';

export interface ABDecisionInput {
  readonly population: ABPopulation;
  readonly predictedModel: string;
  readonly actualModel: string;
  readonly success: boolean;
  readonly sessionId: number;
}

interface ABDecisionRecord {
  readonly population: ABPopulation;
  readonly success: boolean;
  readonly ts: number;
}

export interface ABPopulationStats {
  readonly total: number;
  readonly accuracy: number | null;
}

export interface ABStats {
  readonly learned: ABPopulationStats;
  readonly baseline: ABPopulationStats;
  readonly delta: number | null;
}

export interface ABTrackerLike {
  assignPopulation(isBaselineProbe?: boolean): ABPopulation;
  recordDecision(input: ABDecisionInput): void;
  getStats(): ABStats;
  getAccuracyDelta(): number | null;
  persistStats(sessionId: number | null): void;
}

export class ABTracker implements ABTrackerLike {
  private readonly db: HarnessDb;
  private readonly baselineRate: number;
  private readonly windowSize: number;
  private readonly learnedDecisions: ABDecisionRecord[] = [];
  private readonly baselineDecisions: ABDecisionRecord[] = [];

  constructor(db: HarnessDb, config?: { baselineRate?: number; windowSize?: number }) {
    this.db = db;
    this.baselineRate = config?.baselineRate ?? DEFAULT_BASELINE_RATE;
    this.windowSize = config?.windowSize ?? DEFAULT_WINDOW_SIZE;
  }

  /** Assign a population for the next routing decision. */
  assignPopulation(isBaselineProbe?: boolean): ABPopulation {
    if (isBaselineProbe) return 'baseline';
    return Math.random() < this.baselineRate ? 'baseline' : 'learned';
  }

  /** Record a routing decision outcome. */
  recordDecision(input: ABDecisionInput): void {
    const record: ABDecisionRecord = {
      population: input.population,
      success: input.success,
      ts: Date.now(),
    };

    if (input.population === 'learned') {
      this.learnedDecisions.push(record);
      // Keep bounded
      if (this.learnedDecisions.length > this.windowSize * 2) {
        this.learnedDecisions.splice(0, this.learnedDecisions.length - this.windowSize);
      }
    } else {
      this.baselineDecisions.push(record);
      if (this.baselineDecisions.length > this.windowSize * 2) {
        this.baselineDecisions.splice(0, this.baselineDecisions.length - this.windowSize);
      }
    }
  }

  /** Get stats for both populations. */
  getStats(): ABStats {
    const learned = this.computePopulationStats(this.learnedDecisions);
    const baseline = this.computePopulationStats(this.baselineDecisions);
    const delta = this.getAccuracyDelta();
    return { learned, baseline, delta };
  }

  /** Compute accuracy delta: learned_accuracy - baseline_accuracy. */
  getAccuracyDelta(): number | null {
    const learnedAcc = this.computeWindowAccuracy(this.learnedDecisions);
    const baselineAcc = this.computeWindowAccuracy(this.baselineDecisions);
    if (learnedAcc === null || baselineAcc === null) return null;
    return learnedAcc - baselineAcc;
  }

  /** Persist current A/B stats to harness_metrics table. */
  persistStats(sessionId: number | null): void {
    const stats = this.getStats();
    const insert = this.db.db.prepare(
      'INSERT INTO harness_metrics (session_id, metric_name, metric_value) VALUES (?, ?, ?)'
    );
    const run = this.db.db.transaction(() => {
      insert.run(sessionId, 'ab.learned.accuracy', stats.learned.accuracy);
      insert.run(sessionId, 'ab.learned.total', stats.learned.total);
      insert.run(sessionId, 'ab.baseline.accuracy', stats.baseline.accuracy);
      insert.run(sessionId, 'ab.baseline.total', stats.baseline.total);
      insert.run(sessionId, 'ab.delta', stats.delta);
    });
    run();
  }

  private computePopulationStats(decisions: ABDecisionRecord[]): ABPopulationStats {
    return {
      total: decisions.length,
      accuracy: this.computeWindowAccuracy(decisions),
    };
  }

  private computeWindowAccuracy(decisions: ABDecisionRecord[]): number | null {
    if (decisions.length < this.windowSize) return null;
    const window = decisions.slice(-this.windowSize);
    const successes = window.filter(d => d.success).length;
    return successes / window.length;
  }
}
