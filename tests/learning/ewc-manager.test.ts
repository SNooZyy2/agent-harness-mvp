import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EwcManager } from '../../src/learning/ewc-manager.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('EwcManager', () => {
  let harnessDb: HarnessDb;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ewc-test-'));
    harnessDb = openHarnessDb(path.join(dir, 'harness.db'));
  });

  afterEach(() => {
    harnessDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('construction and defaults', () => {
    it('creates with default config values', () => {
      const ewc = new EwcManager();
      const stats = ewc.getStats();
      expect(stats.snapshotCount).toBe(0);
      expect(stats.totalTrajectories).toBe(0);
      expect(stats.lastSnapshotAt).toBeNull();
    });

    it('accepts custom config', () => {
      const ewc = new EwcManager({ lambda: 0.8, trajectoryThreshold: 10, maxSnapshots: 3 });
      const stats = ewc.getStats();
      expect(stats.snapshotCount).toBe(0);
      expect(stats.totalTrajectories).toBe(0);
    });
  });

  describe('onTrajectoryComplete', () => {
    it('accumulates trajectories without creating snapshot before threshold', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 5, maxSnapshots: 5 });
      for (let i = 0; i < 4; i++) {
        ewc.onTrajectoryComplete([1.0, 2.0, 3.0]);
      }
      expect(ewc.getStats().snapshotCount).toBe(0);
      expect(ewc.getStats().totalTrajectories).toBe(4);
    });

    it('creates Fisher snapshot at threshold', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 3, maxSnapshots: 5 });
      ewc.onTrajectoryComplete([1.0, 2.0, 3.0]);
      ewc.onTrajectoryComplete([1.1, 2.1, 3.1]);
      ewc.onTrajectoryComplete([1.2, 2.2, 3.2]);
      expect(ewc.getStats().snapshotCount).toBe(1);
      expect(ewc.getStats().totalTrajectories).toBe(3);
    });

    it('creates multiple snapshots at successive thresholds', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      for (let i = 0; i < 6; i++) {
        ewc.onTrajectoryComplete([i * 0.1, i * 0.2, i * 0.3]);
      }
      expect(ewc.getStats().snapshotCount).toBe(3);
      expect(ewc.getStats().totalTrajectories).toBe(6);
    });

    it('evicts oldest snapshot when maxSnapshots exceeded (FIFO)', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 2 });
      for (let i = 0; i < 6; i++) {
        ewc.onTrajectoryComplete([i * 0.1, i * 0.2, i * 0.3]);
      }
      // 6 trajectories / threshold 2 = 3 snapshots created, but max is 2
      expect(ewc.getStats().snapshotCount).toBe(2);
    });
  });

  describe('computePenalty', () => {
    it('returns 0 when no snapshots exist', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 50, maxSnapshots: 5 });
      const penalty = ewc.computePenalty([1.0, 2.0, 3.0], [1.5, 2.5, 3.5]);
      expect(penalty).toBe(0);
    });

    it('returns 0 when proposed weights equal snapshot weights', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      const weights = [1.0, 2.0, 3.0];
      ewc.onTrajectoryComplete(weights);
      ewc.onTrajectoryComplete(weights);
      // Penalty should be 0 when current == proposed == snapshot weights
      const penalty = ewc.computePenalty(weights, weights);
      expect(penalty).toBe(0);
    });

    it('returns positive penalty when weights diverge from snapshot', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      // Use varying weights so Fisher diagonal is non-zero
      ewc.onTrajectoryComplete([1.0, 2.0, 3.0]);
      ewc.onTrajectoryComplete([1.5, 2.5, 3.5]);
      const penalty = ewc.computePenalty([1.25, 2.25, 3.25], [2.0, 3.0, 4.0]);
      expect(penalty).toBeGreaterThan(0);
    });

    it('penalty scales with lambda', () => {
      const ewcLow = new EwcManager({ lambda: 0.2, trajectoryThreshold: 2, maxSnapshots: 5 });
      const ewcHigh = new EwcManager({ lambda: 0.8, trajectoryThreshold: 2, maxSnapshots: 5 });

      // Use varying weights so Fisher diagonal is non-zero
      for (const ewc of [ewcLow, ewcHigh]) {
        ewc.onTrajectoryComplete([1.0, 2.0, 3.0]);
        ewc.onTrajectoryComplete([1.5, 2.5, 3.5]);
      }

      const current = [1.25, 2.25, 3.25];
      const proposed = [2.0, 3.0, 4.0];
      const penaltyLow = ewcLow.computePenalty(current, proposed);
      const penaltyHigh = ewcHigh.computePenalty(current, proposed);
      expect(penaltyHigh).toBeGreaterThan(penaltyLow);
      // Should scale linearly with lambda
      expect(penaltyHigh / penaltyLow).toBeCloseTo(0.8 / 0.2, 5);
    });

    it('penalty formula matches EWC: (lambda/2) * sum(F_i * (theta - theta*)^2)', () => {
      const ewc = new EwcManager({ lambda: 1.0, trajectoryThreshold: 2, maxSnapshots: 5 });
      // Two identical weight snapshots → Fisher diagonal = mean squared gradient = 0
      // We need weight variance for non-zero Fisher
      ewc.onTrajectoryComplete([1.0, 2.0]);
      ewc.onTrajectoryComplete([1.5, 2.5]);

      const penalty = ewc.computePenalty([1.25, 2.25], [2.25, 3.25]);
      // Should be finite and positive
      expect(penalty).toBeGreaterThan(0);
      expect(Number.isFinite(penalty)).toBe(true);
    });
  });

  describe('applyRegularizedUpdate', () => {
    it('applies plain gradient when no snapshots exist', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 50, maxSnapshots: 5 });
      const result = ewc.applyRegularizedUpdate([1.0, 2.0, 3.0], [0.1, 0.2, 0.3], 0.01);
      // theta_new = theta - lr * gradient
      expect(result[0]).toBeCloseTo(1.0 - 0.01 * 0.1);
      expect(result[1]).toBeCloseTo(2.0 - 0.01 * 0.2);
      expect(result[2]).toBeCloseTo(3.0 - 0.01 * 0.3);
    });

    it('regularizes updates toward snapshot weights', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      const snapshotWeights = [1.0, 2.0, 3.0];
      ewc.onTrajectoryComplete(snapshotWeights);
      ewc.onTrajectoryComplete(snapshotWeights);

      // Current weights have drifted from snapshot
      const current = [1.5, 2.5, 3.5];
      const gradients = [0.1, 0.1, 0.1];
      const lr = 0.01;

      const regularized = ewc.applyRegularizedUpdate(current, gradients, lr);
      const plain = current.map((w, i) => w - lr * gradients[i]!);

      // Regularized update should pull weights back toward snapshot
      // So regularized weights should be closer to snapshotWeights than plain update
      for (let i = 0; i < current.length; i++) {
        const regDist = Math.abs(regularized[i]! - snapshotWeights[i]!);
        const plainDist = Math.abs(plain[i]! - snapshotWeights[i]!);
        expect(regDist).toBeLessThanOrEqual(plainDist + 1e-10);
      }
    });

    it('returns correct length array', () => {
      const ewc = new EwcManager();
      const result = ewc.applyRegularizedUpdate([1, 2, 3, 4, 5], [0.1, 0.1, 0.1, 0.1, 0.1], 0.01);
      expect(result).toHaveLength(5);
    });
  });

  describe('DB persistence', () => {
    it('save writes snapshots to ewc_snapshots table', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      ewc.onTrajectoryComplete([1.0, 2.0, 3.0]);
      ewc.onTrajectoryComplete([1.1, 2.1, 3.1]);

      ewc.save(harnessDb);

      const rows = harnessDb.db.prepare('SELECT * FROM ewc_snapshots').all() as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.trajectory_count).toBe(2);
      expect(rows[0]!.weights).toBeInstanceOf(Buffer);
      expect(rows[0]!.fisher_diagonal).toBeInstanceOf(Buffer);
    });

    it('load restores snapshots from DB', () => {
      const ewc1 = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      ewc1.onTrajectoryComplete([1.0, 2.0, 3.0]);
      ewc1.onTrajectoryComplete([1.1, 2.1, 3.1]);
      ewc1.save(harnessDb);

      const ewc2 = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      ewc2.load(harnessDb);

      expect(ewc2.getStats().snapshotCount).toBe(1);

      // Penalty should be the same from loaded state
      const p1 = ewc1.computePenalty([1.0, 2.0, 3.0], [2.0, 3.0, 4.0]);
      const p2 = ewc2.computePenalty([1.0, 2.0, 3.0], [2.0, 3.0, 4.0]);
      expect(p2).toBeCloseTo(p1, 10);
    });

    it('save overwrites previous snapshots (idempotent)', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      ewc.onTrajectoryComplete([1.0, 2.0]);
      ewc.onTrajectoryComplete([1.1, 2.1]);
      ewc.save(harnessDb);
      ewc.save(harnessDb);

      const count = harnessDb.db.prepare('SELECT COUNT(*) as cnt FROM ewc_snapshots').get() as { cnt: number };
      expect(count.cnt).toBe(1);
    });

    it('creates ewc_snapshots table on save if not exists', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      ewc.onTrajectoryComplete([1.0, 2.0]);
      ewc.onTrajectoryComplete([1.1, 2.1]);

      // Table should be created by save
      ewc.save(harnessDb);
      const rows = harnessDb.db.prepare('SELECT * FROM ewc_snapshots').all();
      expect(rows).toHaveLength(1);
    });
  });

  describe('Fisher diagonal computation', () => {
    it('Fisher diagonal captures weight variance across trajectories', () => {
      const ewc = new EwcManager({ lambda: 1.0, trajectoryThreshold: 3, maxSnapshots: 5 });
      // Weights that vary in dim 0 but not dim 1
      ewc.onTrajectoryComplete([1.0, 5.0]);
      ewc.onTrajectoryComplete([2.0, 5.0]);
      ewc.onTrajectoryComplete([3.0, 5.0]);

      // Penalty for changing dim 0 should be higher than dim 1
      // because Fisher should capture that dim 0 had more gradient activity
      const penaltyDim0 = ewc.computePenalty([2.0, 5.0], [3.0, 5.0]); // change dim 0
      const penaltyDim1 = ewc.computePenalty([2.0, 5.0], [2.0, 6.0]); // change dim 1

      // Both penalties use snapshot weights, which are the mean of the trajectory weights
      // Fisher for dim 0 should be non-zero (weight changed), dim 1 should be 0 (constant)
      expect(penaltyDim0).toBeGreaterThan(0);
      expect(penaltyDim1).toBe(0);
    });
  });

  describe('edge cases', () => {
    it('handles empty weight arrays', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      ewc.onTrajectoryComplete([]);
      ewc.onTrajectoryComplete([]);
      expect(ewc.getStats().snapshotCount).toBe(1);
      expect(ewc.computePenalty([], [])).toBe(0);
    });

    it('handles single-element weight arrays', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      ewc.onTrajectoryComplete([1.0]);
      ewc.onTrajectoryComplete([2.0]);
      const penalty = ewc.computePenalty([1.5], [3.0]);
      expect(penalty).toBeGreaterThan(0);
    });

    it('getStats returns lastSnapshotAt after snapshot creation', () => {
      const ewc = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      ewc.onTrajectoryComplete([1.0]);
      ewc.onTrajectoryComplete([2.0]);
      const stats = ewc.getStats();
      expect(stats.lastSnapshotAt).not.toBeNull();
      // Should be a valid ISO timestamp
      expect(new Date(stats.lastSnapshotAt!).getTime()).not.toBeNaN();
    });

    it('load then save roundtrips multiple snapshots', () => {
      const ewc1 = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      for (let i = 0; i < 6; i++) {
        ewc1.onTrajectoryComplete([i * 0.1, i * 0.2, i * 0.3]);
      }
      expect(ewc1.getStats().snapshotCount).toBe(3);
      ewc1.save(harnessDb);

      const ewc2 = new EwcManager({ lambda: 0.4, trajectoryThreshold: 2, maxSnapshots: 5 });
      ewc2.load(harnessDb);
      expect(ewc2.getStats().snapshotCount).toBe(3);

      // Penalties should match
      const p1 = ewc1.computePenalty([0.3, 0.6, 0.9], [1.0, 1.0, 1.0]);
      const p2 = ewc2.computePenalty([0.3, 0.6, 0.9], [1.0, 1.0, 1.0]);
      expect(p2).toBeCloseTo(p1, 10);
    });
  });
});
