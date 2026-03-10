/**
 * Accuracy-Gated Routing Circuit Breaker (ADR-007 Part 2, K34).
 *
 * Detects quality failures — a router that consistently misroutes is
 * worse than no router. Operates on a sliding window of decisions.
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

export class AccuracyGatedBreaker {
  private decisions: Decision[] = [];
  private readonly config: RoutingQualityConfig;
  private _tripped = false;
  private trippedAt = 0;

  constructor(config?: Partial<RoutingQualityConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  get tripped(): boolean { return this._tripped; }

  /** Record a routing decision outcome. */
  recordDecision(learned: boolean, success: boolean): void {
    this.decisions.push({ learned, success, ts: Date.now() });
    // Keep buffer bounded
    if (this.decisions.length > this.config.windowSize * 2) {
      this.decisions = this.decisions.slice(-this.config.windowSize);
    }
    this.evaluate();
  }

  /** Get learned routing accuracy over the sliding window. Returns null during warmup. */
  getLearnedAccuracy(): number | null {
    const learned = this.decisions.filter(d => d.learned);
    if (learned.length < this.config.warmupPeriod) return null;
    const recent = learned.slice(-this.config.windowSize);
    return recent.filter(d => d.success).length / recent.length;
  }

  /** Whether to use learned routing for the next request. */
  shouldUseLearnedRouting(): boolean {
    if (!this._tripped) return true;

    // Check cooldown
    const elapsed = Date.now() - this.trippedAt;
    if (elapsed < this.config.cooldownMs) return false;

    // After cooldown: probe at baseline rate
    return Math.random() < this.config.baselineProbeRate;
  }

  /** Whether this specific request should be a baseline probe (10%). */
  isBaselineProbe(): boolean {
    return Math.random() < this.config.baselineProbeRate;
  }

  private evaluate(): void {
    const accuracy = this.getLearnedAccuracy();
    if (accuracy === null) return;

    if (accuracy < this.config.accuracyThreshold && !this._tripped) {
      this._tripped = true;
      this.trippedAt = Date.now();
      process.stderr.write(JSON.stringify({
        event: 'routing_circuit_open',
        accuracy,
        window: this.config.windowSize,
        timestamp: new Date().toISOString(),
      }) + '\n');
    } else if (accuracy >= this.config.accuracyThreshold && this._tripped) {
      this._tripped = false;
      process.stderr.write(JSON.stringify({
        event: 'routing_circuit_closed',
        accuracy,
        timestamp: new Date().toISOString(),
      }) + '\n');
    }
  }
}
