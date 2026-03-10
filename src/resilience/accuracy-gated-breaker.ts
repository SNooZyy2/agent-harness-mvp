import { DegradationLogger } from './degradation-logger.js';

/**
 * Accuracy-Gated Routing Circuit Breaker (ADR-007 Part 2, K34).
 *
 * Detects quality failures — a router that consistently misroutes is
 * worse than no router. Operates on a sliding window of decisions.
 *
 * Workflow-aware (ADR-007 Part 4): tracks accuracy per workflow prefix.
 * If research-learned routes perform badly on coding tasks, the breaker
 * trips for coding while keeping learned routes active for research.
 *
 * Config: 50-decision window, 60% accuracy threshold, 20-decision warmup,
 * 5-minute cooldown, 10% baseline probe rate.
 */

export interface RoutingQualityConfig {
  readonly windowSize: number;
  readonly accuracyThreshold: number;
  readonly warmupPeriod: number;
  readonly cooldownMs: number;
  readonly baselineProbeRate: number;
}

const DEFAULT_CONFIG: RoutingQualityConfig = {
  windowSize: 50,
  accuracyThreshold: 0.60,
  warmupPeriod: 20,
  cooldownMs: 300_000,
  baselineProbeRate: 0.10,
};

interface Decision {
  readonly learned: boolean;
  readonly success: boolean;
  readonly ts: number;
}

const GLOBAL_KEY = '_global';

export class AccuracyGatedBreaker {
  private readonly decisionsMap = new Map<string, Decision[]>();
  private readonly config: RoutingQualityConfig;
  private readonly trippedWorkflows = new Set<string>();
  private readonly trippedAtMap = new Map<string, number>();
  private readonly logger: DegradationLogger;

  constructor(config?: Partial<RoutingQualityConfig>, logger?: DegradationLogger) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.logger = logger ?? new DegradationLogger();
  }

  /** Whether the global breaker is tripped (backward-compatible). */
  get tripped(): boolean {
    return this.trippedWorkflows.has(GLOBAL_KEY);
  }

  /** Whether a specific workflow's breaker is tripped. */
  isTripped(workflowPrefix?: string): boolean {
    const key = workflowPrefix ?? GLOBAL_KEY;
    return this.trippedWorkflows.has(key);
  }

  /** Record a routing decision outcome, optionally per-workflow. */
  recordDecision(learned: boolean, success: boolean, workflowPrefix?: string): void {
    const decision: Decision = { learned, success, ts: Date.now() };

    // Always record to global
    this.appendDecision(GLOBAL_KEY, decision);
    this.evaluate(GLOBAL_KEY);

    // Also record to workflow-specific if provided
    if (workflowPrefix && workflowPrefix !== GLOBAL_KEY) {
      this.appendDecision(workflowPrefix, decision);
      this.evaluate(workflowPrefix);
    }
  }

  /** Get learned routing accuracy over the sliding window. Returns null during warmup. */
  getLearnedAccuracy(workflowPrefix?: string): number | null {
    const key = workflowPrefix ?? GLOBAL_KEY;
    const decisions = this.decisionsMap.get(key) ?? [];
    const learned = decisions.filter(d => d.learned);
    if (learned.length < this.config.warmupPeriod) return null;
    const recent = learned.slice(-this.config.windowSize);
    return recent.filter(d => d.success).length / recent.length;
  }

  /** Whether to use learned routing for the next request. */
  shouldUseLearnedRouting(workflowPrefix?: string): boolean {
    const key = workflowPrefix ?? GLOBAL_KEY;

    if (!this.trippedWorkflows.has(key)) return true;

    // Check cooldown
    const trippedAt = this.trippedAtMap.get(key) ?? 0;
    const elapsed = Date.now() - trippedAt;
    if (elapsed < this.config.cooldownMs) return false;

    // After cooldown: probe at baseline rate
    return Math.random() < this.config.baselineProbeRate;
  }

  /** Whether this specific request should be a baseline probe (10%). */
  isBaselineProbe(): boolean {
    return Math.random() < this.config.baselineProbeRate;
  }

  /** Get all tripped workflow prefixes. */
  getTrippedWorkflows(): ReadonlyArray<string> {
    return [...this.trippedWorkflows].filter(k => k !== GLOBAL_KEY);
  }

  private appendDecision(key: string, decision: Decision): void {
    let decisions = this.decisionsMap.get(key);
    if (!decisions) {
      decisions = [];
      this.decisionsMap.set(key, decisions);
    }
    decisions.push(decision);
    // Keep buffer bounded
    if (decisions.length > this.config.windowSize * 2) {
      this.decisionsMap.set(key, decisions.slice(-this.config.windowSize));
    }
  }

  private evaluate(key: string): void {
    const accuracy = this.getLearnedAccuracy(key === GLOBAL_KEY ? undefined : key);
    if (accuracy === null) return;

    if (accuracy < this.config.accuracyThreshold && !this.trippedWorkflows.has(key)) {
      this.trippedWorkflows.add(key);
      this.trippedAtMap.set(key, Date.now());
      this.logger.log({
        event: 'routing_circuit_open',
        accuracy: parseFloat(accuracy.toFixed(2)),
        window: this.config.windowSize,
        reason: `workflow=${key === GLOBAL_KEY ? 'global' : key}`,
      });
    } else if (accuracy >= this.config.accuracyThreshold && this.trippedWorkflows.has(key)) {
      this.trippedWorkflows.delete(key);
      this.trippedAtMap.delete(key);
      this.logger.log({
        event: 'routing_circuit_closed',
        accuracy: parseFloat(accuracy.toFixed(2)),
        window: this.config.windowSize,
        reason: `workflow=${key === GLOBAL_KEY ? 'global' : key}`,
      });
    }
  }
}
