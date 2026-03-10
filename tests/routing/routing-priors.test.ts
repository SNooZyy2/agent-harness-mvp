import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { RoutingPriorUpdater } from '../../src/routing/routing-priors.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

/**
 * Tests for Routing Prior Updates (ADR-004 Part 9).
 * Priors recomputed from divergence data to improve routing over time.
 */

function makeTmpDb(): { db: HarnessDb; dbPath: string } {
  const dbPath = path.join(os.tmpdir(), `harness-priors-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  return { db: openHarnessDb(dbPath), dbPath };
}

function insertDivergence(
  db: HarnessDb,
  sessionId: number,
  category: string,
  recommended: string,
  actual: string,
  outcome: string,
  quality: number,
): void {
  db.db.prepare(`
    INSERT INTO routing_divergences (session_id, task_category, recommended_model, actual_model, outcome, quality)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(sessionId, category, recommended, actual, outcome, quality);
}

describe('RoutingPriorUpdater (ADR-004 Part 9)', () => {
  let dbInfo: { db: HarnessDb; dbPath: string };

  beforeEach(() => {
    dbInfo = makeTmpDb();
  });

  afterEach(() => {
    dbInfo.db.close();
    try { fs.unlinkSync(dbInfo.dbPath); } catch { /* ignore */ }
  });

  describe('prior recomputation from divergence data', () => {
    it('computes router_wins and claude_wins per category', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      // Router recommended sonnet, Claude used sonnet (follow) → success
      insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'sonnet', 'success', 0.8);
      // Router recommended sonnet, Claude used opus (override) → success
      insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);

      const stats = updater.getCategoryStats('security');
      expect(stats).toBeDefined();
      expect(stats!.routerWins).toBe(1);
      expect(stats!.claudeWins).toBe(1);
      expect(stats!.totalObservations).toBe(2);
    });

    it('counts failures for neither router nor claude wins', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      // Router followed but failed
      insertDivergence(dbInfo.db, 1, 'coding', 'sonnet', 'sonnet', 'failure', 0.2);
      // Claude overrode but failed
      insertDivergence(dbInfo.db, 1, 'coding', 'sonnet', 'opus', 'failure', 0.1);

      const stats = updater.getCategoryStats('coding');
      expect(stats!.routerWins).toBe(0);
      expect(stats!.claudeWins).toBe(0);
      expect(stats!.totalObservations).toBe(2);
    });
  });

  describe('prior adjustment triggers', () => {
    it('does not adjust priors with fewer than 20 observations', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      for (let i = 0; i < 15; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);
      }

      const adjustments = updater.computeAdjustments();
      expect(adjustments).toHaveLength(0);
    });

    it('recommends adjustment when Claude wins >50% over 20+ observations', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      // 15 times Claude overrides to opus and succeeds
      for (let i = 0; i < 15; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);
      }
      // 5 times router is followed and succeeds
      for (let i = 0; i < 5; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'sonnet', 'success', 0.7);
      }

      const adjustments = updater.computeAdjustments();
      expect(adjustments.length).toBeGreaterThanOrEqual(1);

      const secAdj = adjustments.find(a => a.category === 'security');
      expect(secAdj).toBeDefined();
      expect(secAdj!.suggestedModel).toBe('opus');
      expect(secAdj!.claudeWinRate).toBeCloseTo(0.75, 1); // 15/20
    });

    it('does not adjust when router wins majority', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      // Router followed and succeeds mostly
      for (let i = 0; i < 16; i++) {
        insertDivergence(dbInfo.db, 1, 'coding', 'sonnet', 'sonnet', 'success', 0.8);
      }
      for (let i = 0; i < 5; i++) {
        insertDivergence(dbInfo.db, 1, 'coding', 'sonnet', 'opus', 'success', 0.7);
      }

      const adjustments = updater.computeAdjustments();
      const codingAdj = adjustments.find(a => a.category === 'coding');
      expect(codingAdj).toBeUndefined();
    });
  });

  describe('routing accuracy improvement', () => {
    it('accuracy improves after applying adjustments vs static baseline', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      // Scenario: router always recommends sonnet for security,
      // but Claude overrides to opus and gets better results
      for (let i = 0; i < 18; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);
      }
      for (let i = 0; i < 4; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'sonnet', 'success', 0.6);
      }

      const adjustments = updater.computeAdjustments();
      expect(adjustments.length).toBeGreaterThan(0);

      // After adjustment, the router would recommend opus for security
      // which matches Claude's preference → fewer divergences → better accuracy
      const secAdj = adjustments.find(a => a.category === 'security')!;
      expect(secAdj.suggestedModel).toBe('opus');

      // The quality delta should be positive (Claude's choices were better)
      expect(secAdj.qualityDelta).toBeGreaterThan(0);
    });
  });

  describe('multi-category handling', () => {
    it('computes adjustments independently per category', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      // Security: Claude wins
      for (let i = 0; i < 20; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);
      }
      // Coding: router wins
      for (let i = 0; i < 20; i++) {
        insertDivergence(dbInfo.db, 1, 'coding', 'sonnet', 'sonnet', 'success', 0.8);
      }

      const adjustments = updater.computeAdjustments();

      // Only security should have an adjustment
      expect(adjustments.find(a => a.category === 'security')).toBeDefined();
      expect(adjustments.find(a => a.category === 'coding')).toBeUndefined();
    });
  });

  describe('checkAndRecompute() auto-trigger (ADR-004 D11)', () => {
    it('does NOT recompute when count < 20', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      for (let i = 0; i < 19; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);
      }

      const adjustments = updater.checkAndRecompute();
      expect(adjustments).toHaveLength(0);
    });

    it('recomputes when count reaches 20', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      // Insert 15 Claude overrides (winning) and 5 router follows
      for (let i = 0; i < 15; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);
      }
      for (let i = 0; i < 5; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'sonnet', 'success', 0.7);
      }

      const adjustments = updater.checkAndRecompute();
      expect(adjustments.length).toBeGreaterThanOrEqual(1);
      expect(adjustments.find(a => a.category === 'security')).toBeDefined();
    });

    it('recomputes again at 40 (next boundary)', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      // First batch: 20 observations → triggers recompute
      for (let i = 0; i < 15; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);
      }
      for (let i = 0; i < 5; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'sonnet', 'success', 0.7);
      }
      updater.checkAndRecompute(); // triggers at 20, updates lastComputedAt

      // Add 20 more to reach 40
      for (let i = 0; i < 15; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);
      }
      for (let i = 0; i < 5; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'sonnet', 'success', 0.7);
      }

      const adjustments = updater.checkAndRecompute();
      expect(adjustments.length).toBeGreaterThanOrEqual(1);
      expect(adjustments.find(a => a.category === 'security')).toBeDefined();
    });

    it('does NOT recompute at 21 (already computed at 20)', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      // Insert 20 observations and trigger first recompute
      for (let i = 0; i < 15; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);
      }
      for (let i = 0; i < 5; i++) {
        insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'sonnet', 'success', 0.7);
      }
      updater.checkAndRecompute(); // triggers at 20

      // Add 1 more (total 21) — should NOT trigger
      insertDivergence(dbInfo.db, 1, 'security', 'sonnet', 'opus', 'success', 0.9);

      const adjustments = updater.checkAndRecompute();
      expect(adjustments).toHaveLength(0);
    });
  });

  describe('edge cases', () => {
    it('handles empty divergence table', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      const adjustments = updater.computeAdjustments();
      expect(adjustments).toHaveLength(0);
    });

    it('handles empty task_category gracefully', () => {
      const updater = new RoutingPriorUpdater(dbInfo.db);

      dbInfo.db.db.prepare(`
        INSERT INTO routing_divergences (session_id, task_category, recommended_model, actual_model, outcome, quality)
        VALUES (1, '', 'sonnet', 'opus', 'success', 0.8)
      `).run();

      // Empty categories are excluded from computeAdjustments
      const adjustments = updater.computeAdjustments();
      expect(Array.isArray(adjustments)).toBe(true);
      expect(adjustments).toHaveLength(0);
    });
  });
});
