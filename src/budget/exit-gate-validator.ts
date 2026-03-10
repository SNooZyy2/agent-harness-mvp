import type { HarnessDb } from '../shared/types.js';
import type { ABTrackerLike } from './ab-tracker.js';
import type { PerformanceReporter } from './performance-reporter.js';

/**
 * Exit Gate Validator — checks Phase 3 exit criteria programmatically (ADR-008).
 *
 * Criteria:
 * 1. A/B delta >= 10pp over 50-decision window
 * 2. Workflow separation produces distinct routing patterns
 * 3. Agent Booster uses real WASM
 * 4. 50+ stable sessions
 * 5. No degradation below Level 3 for >5% of sessions
 */

const AB_DELTA_THRESHOLD = 0.10;  // 10 percentage points
const MIN_SESSION_COUNT = 50;
const MAX_BELOW_LEVEL3_PCT = 0.05; // 5%

export interface ExitCriterion {
  readonly name: string;
  readonly passed: boolean;
  readonly value: number;
  readonly threshold: number;
}

export interface ExitGateResult {
  readonly passed: boolean;
  readonly criteria: ReadonlyArray<ExitCriterion>;
}

export interface ExitGateValidatorDeps {
  readonly abTracker: ABTrackerLike;
  readonly reporter: PerformanceReporter;
  readonly db: HarnessDb;
}

export class ExitGateValidator {
  private readonly abTracker: ABTrackerLike;
  private readonly reporter: PerformanceReporter;
  private readonly db: HarnessDb;

  constructor(deps: ExitGateValidatorDeps) {
    this.abTracker = deps.abTracker;
    this.reporter = deps.reporter;
    this.db = deps.db;
  }

  /** Validate all Phase 3 exit criteria. */
  validate(): ExitGateResult {
    const criteria: ExitCriterion[] = [
      this.checkABDelta(),
      this.checkWorkflowSeparation(),
      this.checkWasmLoaded(),
      this.checkSessionCount(),
      this.checkDegradationStability(),
    ];

    return {
      passed: criteria.every(c => c.passed),
      criteria,
    };
  }

  private checkABDelta(): ExitCriterion {
    const delta = this.abTracker.getAccuracyDelta();
    return {
      name: 'ab_delta_10pp',
      passed: delta !== null && delta >= AB_DELTA_THRESHOLD,
      value: delta ?? 0,
      threshold: AB_DELTA_THRESHOLD,
    };
  }

  private checkWorkflowSeparation(): ExitCriterion {
    // Check actual routing pattern distinctness: sessions must use >=2 distinct routing strategies (basis values)
    const row = this.db.db.prepare(
      "SELECT COUNT(DISTINCT basis) as distinct_patterns FROM routing_decisions"
    ).get() as { distinct_patterns: number };
    const distinctPatterns = row.distinct_patterns;
    return {
      name: 'workflow_separation',
      passed: distinctPatterns >= 2,
      value: distinctPatterns,
      threshold: 2,
    };
  }

  private checkWasmLoaded(): ExitCriterion {
    const row = this.db.db.prepare(
      "SELECT value FROM metadata WHERE key = 'wasm_loaded'"
    ).get() as { value: string } | undefined;
    const loaded = row?.value === 'true';
    return {
      name: 'wasm_loaded',
      passed: loaded,
      value: loaded ? 1 : 0,
      threshold: 1,
    };
  }

  private checkSessionCount(): ExitCriterion {
    // Count all sessions with any metric, not just those with degradation.level
    const row = this.db.db.prepare(
      "SELECT COUNT(DISTINCT session_id) as cnt FROM harness_metrics WHERE session_id IS NOT NULL"
    ).get() as { cnt: number };
    const count = row.cnt;
    return {
      name: 'session_count_50',
      passed: count >= MIN_SESSION_COUNT,
      value: count,
      threshold: MIN_SESSION_COUNT,
    };
  }

  private checkDegradationStability(): ExitCriterion {
    const rows = this.db.db.prepare(
      "SELECT session_id, MIN(metric_value) as metric_value FROM harness_metrics WHERE metric_name = 'degradation.level' AND metric_value IS NOT NULL GROUP BY session_id"
    ).all() as Array<{ session_id: number; metric_value: number }>;

    if (rows.length === 0) {
      return {
        name: 'degradation_stability',
        passed: false,
        value: 1, // 100% unknown = worst case
        threshold: MAX_BELOW_LEVEL3_PCT,
      };
    }

    const belowLevel3 = rows.filter(r => r.metric_value < 3).length;
    const pct = belowLevel3 / rows.length;
    return {
      name: 'degradation_stability',
      passed: pct <= MAX_BELOW_LEVEL3_PCT,
      value: pct,
      threshold: MAX_BELOW_LEVEL3_PCT,
    };
  }
}
