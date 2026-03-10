import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PatternRegistrar } from '../../src/learning/pattern-registration.js';
import { HarnessRouter } from '../../src/routing/router.js';
import { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

/**
 * Tests for Pattern Registration (ADR-003 Part 7).
 * Verifies that learned SONA pattern centroids get registered
 * as router intents, changing /route output.
 */

function makeTmpDb(): { db: HarnessDb; dbPath: string } {
  const dbPath = path.join(os.tmpdir(), `harness-pattern-reg-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  return { db: openHarnessDb(dbPath), dbPath };
}

// Simulated pattern centroids (as would come from SONA K-means++)
function makeSamplePatterns() {
  return [
    {
      patternId: 1,
      centroid: new Float32Array(384).fill(0.01),
      confidence: 0.85,
      label: 'opus:security-audit',
      memberCount: 15,
      avgQuality: 0.9,
    },
    {
      patternId: 2,
      centroid: new Float32Array(384).fill(0.02),
      confidence: 0.72,
      label: 'sonnet:feature-impl',
      memberCount: 20,
      avgQuality: 0.7,
    },
  ];
}

// In-memory vector DB for testing (mimics @ruvector/router VectorDb interface)
class TestVectorDb {
  private vectors = new Map<string, Float32Array>();

  insert(id: string, vector: Float32Array): void {
    this.vectors.set(id, new Float32Array(vector));
  }

  search(vector: Float32Array, topK: number): Array<{ id: string; score: number }> {
    const results: Array<{ id: string; score: number }> = [];
    for (const [id, stored] of this.vectors) {
      let dot = 0;
      for (let i = 0; i < vector.length; i++) {
        dot += vector[i] * stored[i];
      }
      // Lower score = more similar (distance-like)
      results.push({ id, score: 1 - dot });
    }
    results.sort((a, b) => a.score - b.score);
    return results.slice(0, topK);
  }

  count(): number {
    return this.vectors.size;
  }
}

// Mock accelerator that provides a test VectorDb
function makeMockAcceleratorWithRouter(vectorDb: TestVectorDb) {
  return {
    getNativeModule<T>(name: string): T | null {
      if (name === 'router') {
        return {
          VectorDb: class {
            constructor() { return vectorDb; }
          },
        } as T;
      }
      return null;
    },
    getCapability() { return null; },
    getDegradationLevel() { return 3; },
    getLoadedModules() { return ['router']; },
    getMissingModules() { return ['sona']; },
  } as unknown as NativeAccelerator;
}

describe('PatternRegistrar (ADR-003 Part 7)', () => {
  let dbInfo: { db: HarnessDb; dbPath: string };

  beforeEach(() => {
    dbInfo = makeTmpDb();
  });

  afterEach(() => {
    dbInfo.db.close();
    try { fs.unlinkSync(dbInfo.dbPath); } catch { /* ignore */ }
  });

  describe('centroid registration', () => {
    it('registers pattern centroids as router intent vectors', async () => {
      const vectorDb = new TestVectorDb();
      const accelerator = makeMockAcceleratorWithRouter(vectorDb);
      const router = new HarnessRouter(accelerator, dbInfo.db);
      await router.initialize();

      const initialCount = vectorDb.count();
      const registrar = new PatternRegistrar(router, dbInfo.db);
      const patterns = makeSamplePatterns();

      registrar.registerPatterns(patterns);

      // Should have added 2 new vectors
      expect(vectorDb.count()).toBe(initialCount + 2);
    });

    it('persists registered patterns to sona_patterns table', async () => {
      const vectorDb = new TestVectorDb();
      const accelerator = makeMockAcceleratorWithRouter(vectorDb);
      const router = new HarnessRouter(accelerator, dbInfo.db);
      await router.initialize();

      const registrar = new PatternRegistrar(router, dbInfo.db);
      registrar.registerPatterns(makeSamplePatterns());

      const rows = dbInfo.db.db.prepare('SELECT * FROM sona_patterns').all() as Array<{
        pattern_id: number;
        confidence: number;
        label: string;
        member_count: number;
      }>;
      expect(rows).toHaveLength(2);
      expect(rows[0].confidence).toBeCloseTo(0.85, 2);
    });
  });

  describe('route output changes after registration', () => {
    it('/route output changes when a matching centroid is registered', async () => {
      const vectorDb = new TestVectorDb();
      const accelerator = makeMockAcceleratorWithRouter(vectorDb);
      const router = new HarnessRouter(accelerator, dbInfo.db);
      await router.initialize();

      // Route before registration
      const before = router.route({ taskDescription: 'some unique unusual task xyz' });

      // Register a pattern whose centroid matches the task embedding
      const registrar = new PatternRegistrar(router, dbInfo.db);
      const { hashEmbed } = await import('../../src/shared/hash-embed.js');
      const taskEmbedding = hashEmbed('some unique unusual task xyz');

      registrar.registerPatterns([{
        patternId: 99,
        centroid: taskEmbedding,
        confidence: 0.95,
        label: 'opus:custom-pattern',
        memberCount: 10,
        avgQuality: 0.85,
      }]);

      // Route after registration — should find the exact match
      const after = router.route({ taskDescription: 'some unique unusual task xyz' });

      // The registered pattern should influence routing
      // Either the reason changes or the confidence changes
      expect(after.reason).not.toBe(before.reason);
    });
  });

  describe('result reporting', () => {
    it('returns count of registered patterns', async () => {
      const vectorDb = new TestVectorDb();
      const accelerator = makeMockAcceleratorWithRouter(vectorDb);
      const router = new HarnessRouter(accelerator, dbInfo.db);
      await router.initialize();

      const registrar = new PatternRegistrar(router, dbInfo.db);
      const result = registrar.registerPatterns(makeSamplePatterns());

      expect(result.registered).toBe(2);
      expect(result.skipped).toBe(0);
    });

    it('skips patterns with confidence below 0.6 threshold', async () => {
      const vectorDb = new TestVectorDb();
      const accelerator = makeMockAcceleratorWithRouter(vectorDb);
      const router = new HarnessRouter(accelerator, dbInfo.db);
      await router.initialize();

      const registrar = new PatternRegistrar(router, dbInfo.db);
      const result = registrar.registerPatterns([{
        patternId: 1,
        centroid: new Float32Array(384).fill(0.01),
        confidence: 0.4, // Below threshold
        label: 'sonnet:low-conf',
        memberCount: 2,
        avgQuality: 0.3,
      }]);

      expect(result.registered).toBe(0);
      expect(result.skipped).toBe(1);
    });
  });

  describe('idempotency', () => {
    it('updates existing patterns on re-registration', async () => {
      const vectorDb = new TestVectorDb();
      const accelerator = makeMockAcceleratorWithRouter(vectorDb);
      const router = new HarnessRouter(accelerator, dbInfo.db);
      await router.initialize();

      const registrar = new PatternRegistrar(router, dbInfo.db);
      const patterns = makeSamplePatterns();

      registrar.registerPatterns(patterns);
      const countAfterFirst = dbInfo.db.db.prepare('SELECT COUNT(*) as cnt FROM sona_patterns').get() as { cnt: number };

      // Re-register with updated confidence
      patterns[0].confidence = 0.95;
      registrar.registerPatterns(patterns);
      const countAfterSecond = dbInfo.db.db.prepare('SELECT COUNT(*) as cnt FROM sona_patterns').get() as { cnt: number };

      // Should not duplicate rows
      expect(countAfterSecond.cnt).toBe(countAfterFirst.cnt);

      // Should have updated confidence
      const row = dbInfo.db.db.prepare('SELECT confidence FROM sona_patterns WHERE pattern_id = 1').get() as { confidence: number };
      expect(row.confidence).toBeCloseTo(0.95, 2);
    });
  });
});
