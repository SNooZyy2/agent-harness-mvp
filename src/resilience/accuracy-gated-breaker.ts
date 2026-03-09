export interface RoutingQualityConfig {
  readonly windowSize: number;
  readonly accuracyThreshold: number;
  readonly warmupPeriod: number;
  readonly cooldownMs: number;
  readonly baselineProbeRate: number;
}

interface Decision {
  readonly learned: boolean;
  readonly success: boolean;
  readonly ts: number;
}

const DEFAULT_CONFIG: RoutingQualityConfig = {
  windowSize: 50,
  accuracyThreshold: 0.6,
  warmupPeriod: 20,
  cooldownMs: 300_000,
  baselineProbeRate: 0.1,
};

/**
 * AccuracyGatedBreaker — trips when learned routing accuracy drops below
 * threshold (ADR-007 Part 3, K34).
 *
 * Unlike standard circuit breakers that detect crashes, this detects
 * quality failures: a router that consistently misroutes is worse than
 * no router.
 */
export class AccuracyGatedBreaker {
  private decisions: Decision[] = [];
  private readonly config: RoutingQualityConfig;
  private trippedAt: number | null = null;

  constructor(config: Partial<RoutingQualityConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  recordDecision(learned: boolean, success: boolean): void {
    this.decisions.push({ learned, success, ts: Date.now() });
    if (this.decisions.length > this.config.windowSize * 2) {
      this.decisions = this.decisions.slice(-this.config.windowSize);
    }

    // Check if we should trip
    const accuracy = this.getLearnedAccuracy();
    if (accuracy !== null && accuracy < this.config.accuracyThreshold) {
      this.trippedAt = Date.now();
    }
  }

  getLearnedAccuracy(): number | null {
    const learned = this.decisions.filter(d => d.learned);
    if (learned.length < this.config.warmupPeriod) return null;
    const recent = learned.slice(-this.config.windowSize);
    return recent.filter(d => d.success).length / recent.length;
  }

  shouldUseLearnedRouting(): boolean {
    if (this.trippedAt !== null) {
      if (Date.now() - this.trippedAt < this.config.cooldownMs) {
        return false;
      }
      // Cooldown expired — enter probe phase (keep history for continuity)
      this.trippedAt = null;
      return true;
    }

    // During probe phase after cooldown, use baseline probeRate of the time
    if (this.isProbing()) {
      return Math.random() >= this.config.baselineProbeRate;
    }

    const accuracy = this.getLearnedAccuracy();
    if (accuracy === null) return true; // Warmup: use learned
    return accuracy >= this.config.accuracyThreshold;
  }

  private isProbing(): boolean {
    const learned = this.decisions.filter(d => d.learned);
    // Probe phase: we have enough history but accuracy is borderline
    // (just recovered from a trip, testing if learned routing is viable)
    if (learned.length < this.config.warmupPeriod) return false;
    const recent = learned.slice(-this.config.windowSize);
    const accuracy = recent.filter(d => d.success).length / recent.length;
    return accuracy < this.config.accuracyThreshold;
  }
}
