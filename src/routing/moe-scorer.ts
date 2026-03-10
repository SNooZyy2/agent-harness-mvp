import type { HarnessDb } from '../shared/types.js';

/**
 * MoE (Mixture-of-Experts) scorer for multi-factor routing decisions (ADR-004).
 *
 * Combines multiple routing signals through a gating network:
 *   1. SONA embedding similarity (from existing trajectory matching)
 *   2. Task complexity (keyword/heuristic based)
 *   3. Historical routing accuracy (from DB trajectory data)
 *   4. File type diversity (from task context)
 *
 * The gating network is a simple weighted combination. Weights are updated
 * based on routing outcomes and persisted to harness.db for cross-session learning.
 *
 * JS fallback for @ruvector/attention — the native module is not installed,
 * so this pure TypeScript implementation IS the implementation for now.
 */

// --- Interfaces ---

export interface MoEFactors {
  readonly sonaSimilarity: number;
  readonly complexity: number;
  readonly historicalAccuracy: number;
  readonly fileTypeDiversity: number;
}

export interface MoEResult {
  readonly scores: Map<string, number>;
  readonly gatingWeights: number[];
  readonly selectedModel: string;
}

export interface MoEInput {
  readonly taskDescription: string;
  readonly fileTypes: readonly string[];
  readonly sonaSimilarity?: number;
}

export interface MoEOutcome {
  readonly selectedModel: string;
  readonly actualOutcome: 'success' | 'failure' | 'partial' | 'escalated';
  readonly factors: MoEFactors;
}

/** Dependency-injection interface for MoE scoring. */
export interface MoEScorerLike {
  score(input: MoEInput): MoEResult;
  computeFactors(input: MoEInput): MoEFactors;
  updateWeights(outcome: MoEOutcome): void;
}

// --- Complexity keywords ---

const COMPLEXITY_HIGH = [
  'architect', 'security', 'distributed', 'migration', 'refactor',
  'performance', 'audit', 'threat', 'complex', 'critical',
  'production', 'deployment', 'scale', 'concurrent', 'protocol',
];

const COMPLEXITY_LOW = [
  'typo', 'rename', 'format', 'lint', 'comment', 'simple',
  'trivial', 'whitespace', 'import', 'sort', 'move',
];

// --- Tier model mappings ---

const TIER_MODELS: Record<string, string> = {
  opus: 'claude-opus-4-6',
  sonnet: 'claude-sonnet-4-6',
  haiku: 'claude-haiku-4-5-20251001',
};

const TIERS = ['opus', 'sonnet', 'haiku'] as const;

// Default equal weights for 4 factors: [sona, complexity, historical, fileType]
const DEFAULT_WEIGHTS = [0.25, 0.25, 0.25, 0.25];

// Learning rate for weight updates
const LEARNING_RATE = 0.05;

const METADATA_KEY = 'moe_gating_weights';

export class MoEScorer implements MoEScorerLike {
  private gatingWeights: number[];
  private readonly harnessDb: HarnessDb;

  constructor(harnessDb: HarnessDb) {
    this.harnessDb = harnessDb;
    this.gatingWeights = [...DEFAULT_WEIGHTS];
  }

  /**
   * Compute all MoE factors for a given task input.
   */
  computeFactors(input: MoEInput): MoEFactors {
    return {
      sonaSimilarity: input.sonaSimilarity ?? 0,
      complexity: this.computeComplexity(input.taskDescription),
      historicalAccuracy: this.computeHistoricalAccuracy(),
      fileTypeDiversity: this.computeFileTypeDiversity(input.fileTypes),
    };
  }

  /**
   * Score all tiers using the MoE gating network.
   * Returns normalized scores (sum to 1.0) and the selected model.
   */
  score(input: MoEInput): MoEResult {
    let factors: MoEFactors;
    try {
      factors = this.computeFactors(input);
    } catch {
      // Graceful degradation: use neutral factors
      factors = {
        sonaSimilarity: 0,
        complexity: 0.5,
        historicalAccuracy: 0.5,
        fileTypeDiversity: 0,
      };
    }

    const factorArray = [
      factors.sonaSimilarity,
      factors.complexity,
      factors.historicalAccuracy,
      factors.fileTypeDiversity,
    ];

    // Compute weighted factor score (single scalar from gating network)
    const weights = this.gatingWeights;
    let weightedScore = 0;
    for (let i = 0; i < 4; i++) {
      weightedScore += weights[i] * factorArray[i];
    }

    // Map the weighted score to per-tier scores.
    // Higher weighted score → favor opus; lower → favor haiku.
    // Use a softmax-like distribution based on tier "power levels" and the weighted score.
    const rawScores = new Map<string, number>();

    // Tier power: opus=1.0, sonnet=0.5, haiku=0.0
    // Score for each tier = exp(tierPower * weightedScore * scale)
    const tierPowers: Record<string, number> = { opus: 2.0, sonnet: 0.5, haiku: -1.0 };
    const scale = 3.0; // amplify differentiation

    let expSum = 0;
    for (const tier of TIERS) {
      const power = tierPowers[tier];
      const raw = Math.exp(power * weightedScore * scale);
      rawScores.set(tier, raw);
      expSum += raw;
    }

    // Normalize to sum to 1.0
    const scores = new Map<string, number>();
    for (const tier of TIERS) {
      scores.set(tier, (rawScores.get(tier) ?? 0) / expSum);
    }

    // Select tier with highest score
    let bestTier = 'sonnet';
    let bestScore = 0;
    for (const [tier, s] of scores) {
      if (s > bestScore) {
        bestScore = s;
        bestTier = tier;
      }
    }

    return {
      scores,
      gatingWeights: [...this.gatingWeights],
      selectedModel: TIER_MODELS[bestTier] ?? TIER_MODELS.sonnet,
    };
  }

  /**
   * Update gating weights based on a routing outcome.
   * Positive outcomes (success/partial): increase weights for high-value factors.
   * Negative outcomes (failure/escalated): apply negative reinforcement — decrease
   * weights for factors that had high values, since they led to a bad outcome (ADR-004 D11).
   */
  updateWeights(outcome: MoEOutcome): void {
    const factorArray = [
      outcome.factors.sonaSimilarity,
      outcome.factors.complexity,
      outcome.factors.historicalAccuracy,
      outcome.factors.fileTypeDiversity,
    ];

    const mean = factorArray.reduce((a, b) => a + b, 0) / 4;

    // Positive outcomes: reinforce factors that had high values (they were informative).
    // Negative outcomes: penalize factors that had high values (they misled routing).
    const sign = (outcome.actualOutcome === 'success' || outcome.actualOutcome === 'partial')
      ? 1
      : -1;

    for (let i = 0; i < 4; i++) {
      const delta = sign * (factorArray[i] - mean) * LEARNING_RATE;
      this.gatingWeights[i] = Math.max(0.01, this.gatingWeights[i] + delta);
    }

    // Re-normalize weights to sum to 1.0
    this.normalizeWeights();
  }

  /** Get current gating weights (copy). */
  getGatingWeights(): number[] {
    return [...this.gatingWeights];
  }

  /** Set gating weights directly (for testing or manual override). */
  setGatingWeights(weights: number[]): void {
    if (weights.length !== 4) throw new Error('Gating weights must have exactly 4 elements');
    this.gatingWeights = [...weights];
    this.normalizeWeights();
  }

  /** Persist current gating weights to harness.db metadata table. */
  persistWeights(): void {
    try {
      this.harnessDb.db.prepare(
        'INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)'
      ).run(METADATA_KEY, JSON.stringify(this.gatingWeights));
    } catch {
      // Non-fatal: persistence failure doesn't affect scoring
    }
  }

  /** Load gating weights from harness.db metadata table. */
  loadWeights(): void {
    try {
      const row = this.harnessDb.db.prepare(
        'SELECT value FROM metadata WHERE key = ?'
      ).get(METADATA_KEY) as { value: string } | undefined;

      if (row) {
        const parsed = JSON.parse(row.value) as number[];
        if (Array.isArray(parsed) && parsed.length === 4) {
          this.gatingWeights = parsed;
        }
      }
    } catch {
      // Non-fatal: load failure uses defaults
    }
  }

  // --- Private factor computation ---

  private computeComplexity(taskDescription: string): number {
    const desc = taskDescription.toLowerCase();

    let highCount = 0;
    let lowCount = 0;

    for (const kw of COMPLEXITY_HIGH) {
      if (desc.includes(kw)) highCount++;
    }
    for (const kw of COMPLEXITY_LOW) {
      if (desc.includes(kw)) lowCount++;
    }

    const total = highCount + lowCount;
    if (total === 0) return 0.5; // Neutral

    // Ratio of high-complexity keywords
    return highCount / total;
  }

  private computeHistoricalAccuracy(): number {
    try {
      const row = this.harnessDb.db.prepare(`
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN diverged = 0 THEN 1 ELSE 0 END) as correct
        FROM routing_decisions
        WHERE is_shadow = 0
      `).get() as { total: number; correct: number } | undefined;

      if (!row || row.total === 0) return 0.5; // Default when no data
      return row.correct / row.total;
    } catch {
      return 0.5; // Graceful degradation
    }
  }

  private computeFileTypeDiversity(fileTypes: readonly string[]): number {
    if (fileTypes.length === 0) return 0;
    // Unique file types / max expected diversity (5 types = full diversity)
    const unique = new Set(fileTypes).size;
    return Math.min(1.0, unique / 5);
  }

  private normalizeWeights(): void {
    const sum = this.gatingWeights.reduce((a, b) => a + b, 0);
    if (sum > 0) {
      for (let i = 0; i < this.gatingWeights.length; i++) {
        this.gatingWeights[i] /= sum;
      }
    }
  }
}
