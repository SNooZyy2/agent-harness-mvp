import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MoEScorer, type MoEScorerLike } from '../../src/routing/moe-scorer.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('MoEScorer', () => {
  let harnessDb: HarnessDb;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moe-test-'));
    harnessDb = openHarnessDb(path.join(dir, 'harness.db'));
  });

  afterEach(() => {
    harnessDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('factor computation', () => {
    it('computes task complexity score from keywords', () => {
      const scorer = new MoEScorer(harnessDb);

      // Complex task should score high
      const complexFactors = scorer.computeFactors({
        taskDescription: 'architect a complex distributed system with security audit',
        fileTypes: [],
      });
      expect(complexFactors.complexity).toBeGreaterThan(0.5);

      // Simple task should score low
      const simpleFactors = scorer.computeFactors({
        taskDescription: 'fix a typo in readme',
        fileTypes: [],
      });
      expect(simpleFactors.complexity).toBeLessThan(0.5);
    });

    it('computes file type distribution score', () => {
      const scorer = new MoEScorer(harnessDb);

      // Multiple file types = higher complexity signal
      const multiFactors = scorer.computeFactors({
        taskDescription: 'update code',
        fileTypes: ['.ts', '.tsx', '.css', '.sql', '.yaml'],
      });

      const singleFactors = scorer.computeFactors({
        taskDescription: 'update code',
        fileTypes: ['.ts'],
      });

      expect(multiFactors.fileTypeDiversity).toBeGreaterThan(singleFactors.fileTypeDiversity);
    });

    it('computes historical accuracy from DB trajectory data', () => {
      const scorer = new MoEScorer(harnessDb);

      // Seed trajectories first (FK target)
      harnessDb.db.prepare(`
        INSERT INTO sona_trajectories (id, trajectory_id, session_id, task_description, model, quality, outcome)
        VALUES (1, 1, 1, 'test task 1', 'claude-sonnet-4-6', 0.8, 'success')
      `).run();
      harnessDb.db.prepare(`
        INSERT INTO sona_trajectories (id, trajectory_id, session_id, task_description, model, quality, outcome)
        VALUES (2, 2, 1, 'test task 2', 'claude-opus-4-6', 0.3, 'failure')
      `).run();

      // Seed routing decisions referencing the trajectories
      harnessDb.db.prepare(`
        INSERT INTO routing_decisions (trajectory_id, session_id, recommended_model, actual_model, quality, confidence, basis, diverged, is_shadow, timestamp)
        VALUES (1, 1, 'claude-sonnet-4-6', 'claude-sonnet-4-6', 0.8, 0.7, 'keyword:test', 0, 0, ?)
      `).run(Date.now());
      harnessDb.db.prepare(`
        INSERT INTO routing_decisions (trajectory_id, session_id, recommended_model, actual_model, quality, confidence, basis, diverged, is_shadow, timestamp)
        VALUES (2, 1, 'claude-sonnet-4-6', 'claude-opus-4-6', 0.3, 0.5, 'keyword:test', 1, 0, ?)
      `).run(Date.now());

      const factors = scorer.computeFactors({
        taskDescription: 'some task',
        fileTypes: [],
      });

      // Historical accuracy = correct / total = 1/2 = 0.5
      expect(factors.historicalAccuracy).toBeCloseTo(0.5, 1);
    });

    it('defaults historical accuracy to 0.5 when no data exists', () => {
      const scorer = new MoEScorer(harnessDb);

      const factors = scorer.computeFactors({
        taskDescription: 'some task',
        fileTypes: [],
      });

      expect(factors.historicalAccuracy).toBe(0.5);
    });

    it('computes embedding similarity factor when provided', () => {
      const scorer = new MoEScorer(harnessDb);

      const factors = scorer.computeFactors({
        taskDescription: 'some task',
        fileTypes: [],
        sonaSimilarity: 0.85,
      });

      expect(factors.sonaSimilarity).toBe(0.85);
    });

    it('defaults SONA similarity to 0 when not provided', () => {
      const scorer = new MoEScorer(harnessDb);

      const factors = scorer.computeFactors({
        taskDescription: 'some task',
        fileTypes: [],
      });

      expect(factors.sonaSimilarity).toBe(0);
    });
  });

  describe('gating weights', () => {
    it('weights influence the final score', () => {
      const scorer = new MoEScorer(harnessDb);

      // Set extreme gating weights favoring complexity
      scorer.setGatingWeights([0.0, 1.0, 0.0, 0.0]);

      const result = scorer.score({
        taskDescription: 'architect a complex distributed system with security',
        fileTypes: [],
      });

      // With complexity-only weight, complex task should strongly favor opus
      const opusScore = result.scores.get('opus') ?? 0;
      const haikuScore = result.scores.get('haiku') ?? 0;
      expect(opusScore).toBeGreaterThan(haikuScore);
    });

    it('equal weights blend all factors', () => {
      const scorer = new MoEScorer(harnessDb);

      scorer.setGatingWeights([0.25, 0.25, 0.25, 0.25]);

      const result = scorer.score({
        taskDescription: 'fix a typo',
        fileTypes: ['.ts'],
      });

      // Result should be valid
      expect(result.selectedModel).toBeTruthy();
      expect(result.gatingWeights).toHaveLength(4);
    });

    it('updates weights based on routing outcomes', () => {
      const scorer = new MoEScorer(harnessDb);

      const initialWeights = [...scorer.getGatingWeights()];

      // Record outcome: complexity factor was most predictive
      scorer.updateWeights({
        selectedModel: 'claude-opus-4-6',
        actualOutcome: 'success',
        factors: {
          sonaSimilarity: 0.2,
          complexity: 0.9,
          historicalAccuracy: 0.5,
          fileTypeDiversity: 0.3,
        },
      });

      const updatedWeights = scorer.getGatingWeights();

      // Weights should have changed
      const changed = initialWeights.some((w, i) => Math.abs(w - updatedWeights[i]) > 1e-6);
      expect(changed).toBe(true);
    });

    it('decreases weights for failure/escalated outcomes (negative reinforcement)', () => {
      const scorer = new MoEScorer(harnessDb);

      // Set equal weights to start
      scorer.setGatingWeights([0.25, 0.25, 0.25, 0.25]);
      const initialWeights = [...scorer.getGatingWeights()];

      // Record a failure outcome where complexity factor was highest
      scorer.updateWeights({
        selectedModel: 'claude-opus-4-6',
        actualOutcome: 'failure',
        factors: {
          sonaSimilarity: 0.2,
          complexity: 0.9,
          historicalAccuracy: 0.3,
          fileTypeDiversity: 0.1,
        },
      });

      const updatedWeights = scorer.getGatingWeights();

      // The complexity factor (index 1) had the highest value and led to a bad outcome,
      // so its weight should decrease via negative reinforcement
      expect(updatedWeights[1]).toBeLessThan(initialWeights[1]);
    });

    it('persists gating weights to DB', () => {
      const scorer1 = new MoEScorer(harnessDb);
      scorer1.setGatingWeights([0.1, 0.4, 0.3, 0.2]);
      scorer1.persistWeights();

      // Create a new scorer — it should load persisted weights
      const scorer2 = new MoEScorer(harnessDb);
      scorer2.loadWeights();

      const loaded = scorer2.getGatingWeights();
      expect(loaded[0]).toBeCloseTo(0.1, 5);
      expect(loaded[1]).toBeCloseTo(0.4, 5);
      expect(loaded[2]).toBeCloseTo(0.3, 5);
      expect(loaded[3]).toBeCloseTo(0.2, 5);
    });
  });

  describe('scoring', () => {
    it('returns scores for all three tiers', () => {
      const scorer = new MoEScorer(harnessDb);

      const result = scorer.score({
        taskDescription: 'implement new feature',
        fileTypes: ['.ts'],
      });

      expect(result.scores.has('opus')).toBe(true);
      expect(result.scores.has('sonnet')).toBe(true);
      expect(result.scores.has('haiku')).toBe(true);
    });

    it('scores are normalized (sum to approximately 1.0)', () => {
      const scorer = new MoEScorer(harnessDb);

      const result = scorer.score({
        taskDescription: 'refactor the authentication module',
        fileTypes: ['.ts', '.tsx'],
      });

      const total = (result.scores.get('opus') ?? 0)
        + (result.scores.get('sonnet') ?? 0)
        + (result.scores.get('haiku') ?? 0);

      expect(total).toBeCloseTo(1.0, 2);
    });

    it('selects the model with the highest score', () => {
      const scorer = new MoEScorer(harnessDb);

      const result = scorer.score({
        taskDescription: 'architect a complex distributed security-critical system',
        fileTypes: ['.ts', '.tsx', '.sql', '.yaml', '.proto'],
      });

      const maxTier = [...result.scores.entries()].sort((a, b) => b[1] - a[1])[0]![0];
      expect(result.selectedModel).toContain(maxTier);
    });

    it('returns four gating weights', () => {
      const scorer = new MoEScorer(harnessDb);

      const result = scorer.score({
        taskDescription: 'fix a bug',
        fileTypes: [],
      });

      expect(result.gatingWeights).toHaveLength(4);
      // Weights should sum to ~1.0
      const weightSum = result.gatingWeights.reduce((a, b) => a + b, 0);
      expect(weightSum).toBeCloseTo(1.0, 2);
    });
  });

  describe('graceful degradation', () => {
    it('falls back to single-factor when factors throw', () => {
      const scorer = new MoEScorer(harnessDb);

      // Close DB to simulate failure in historical accuracy lookup
      harnessDb.close();

      // Should not throw — falls back gracefully
      const result = scorer.score({
        taskDescription: 'implement new feature',
        fileTypes: ['.ts'],
      });

      expect(result.selectedModel).toBeTruthy();
      expect(result.scores.size).toBe(3);
    });
  });

  describe('MoEScorerLike interface', () => {
    it('conforms to MoEScorerLike interface', () => {
      const scorer: MoEScorerLike = new MoEScorer(harnessDb);

      // Should have the required methods
      expect(typeof scorer.score).toBe('function');
      expect(typeof scorer.computeFactors).toBe('function');
      expect(typeof scorer.updateWeights).toBe('function');
    });
  });
});

describe('MoE integration: different results for complex vs simple tasks', () => {
  let harnessDb: HarnessDb;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moe-int-'));
    harnessDb = openHarnessDb(path.join(dir, 'harness.db'));
  });

  afterEach(() => {
    harnessDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('MoE routing produces different results for complex vs simple tasks', () => {
    const scorer = new MoEScorer(harnessDb);

    // Heavily weight complexity factor to make differentiation clear
    scorer.setGatingWeights([0.1, 0.6, 0.1, 0.2]);

    const complexResult = scorer.score({
      taskDescription: 'architect a complex distributed security-critical system with migration',
      fileTypes: ['.ts', '.tsx', '.sql', '.yaml', '.proto', '.graphql'],
    });

    const simpleResult = scorer.score({
      taskDescription: 'fix a simple typo in a comment',
      fileTypes: ['.ts'],
    });

    // Complex task should favor opus more
    const complexOpus = complexResult.scores.get('opus') ?? 0;
    const simpleOpus = simpleResult.scores.get('opus') ?? 0;
    expect(complexOpus).toBeGreaterThan(simpleOpus);

    // Simple task should favor haiku more
    const complexHaiku = complexResult.scores.get('haiku') ?? 0;
    const simpleHaiku = simpleResult.scores.get('haiku') ?? 0;
    expect(simpleHaiku).toBeGreaterThan(complexHaiku);
  });
});
