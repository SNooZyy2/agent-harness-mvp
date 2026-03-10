import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { HarnessRouter } from '../../src/routing/router.js';
import { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb } from '../../src/shared/types.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('HarnessRouter', () => {
  let accelerator: NativeAccelerator;
  let harnessDb: HarnessDb;
  let dir: string;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-test-'));
    accelerator = new NativeAccelerator();
    await accelerator.initialize();
    harnessDb = openHarnessDb(path.join(dir, 'harness.db'));
  });

  afterEach(() => {
    harnessDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('initializes with native VectorDb when available', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    const stats = router.getStats();
    // If native router is available, vectorCount > 0 (seeded intents)
    if (accelerator.getNativeModule('router')) {
      expect(stats.vectorCount).toBeGreaterThan(0);
    }
  });

  it('routes security tasks to opus via keyword fallback', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    const result = router.route({ taskDescription: 'security audit of authentication module' });
    expect(result.tier).toBe('opus');
    expect(result.model).toBe('claude-opus-4-6');
  });

  it('routes architecture tasks to opus', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    const result = router.route({ taskDescription: 'architect the new microservices platform' });
    expect(result.tier).toBe('opus');
  });

  it('routes formatting tasks to haiku', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    const result = router.route({ taskDescription: 'format the code in main.ts' });
    expect(result.tier).toBe('haiku');
  });

  it('routes typo fixes to haiku', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    const result = router.route({ taskDescription: 'fix typo in error message' });
    expect(result.tier).toBe('haiku');
  });

  it('routes rename tasks to haiku', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    const result = router.route({ taskDescription: 'rename variable userName to user_name' });
    expect(result.tier).toBe('haiku');
  });

  it('defaults to sonnet for ambiguous tasks', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    const result = router.route({ taskDescription: 'update the payment handler logic' });
    expect(result.tier).toBe('sonnet');
    expect(result.model).toBe('claude-sonnet-4-6');
  });

  it('tracks routing statistics', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    router.route({ taskDescription: 'fix typo' });
    router.route({ taskDescription: 'architect system' });
    router.route({ taskDescription: 'update handler' });

    const stats = router.getStats();
    expect(stats.totalRoutes).toBe(3);
    expect(stats.nativeRoutes + stats.fallbackRoutes).toBe(3);
  });

  it('returns confidence in [0, 1] range', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    const result = router.route({ taskDescription: 'implement user authentication' });
    expect(result.confidence).toBeGreaterThanOrEqual(0);
    expect(result.confidence).toBeLessThanOrEqual(1);
  });

  it('includes reason in response', async () => {
    const router = new HarnessRouter(accelerator, harnessDb);
    await router.initialize();

    const result = router.route({ taskDescription: 'fix typo in readme' });
    expect(result.reason).toBeDefined();
    expect(result.reason.length).toBeGreaterThan(0);
  });

  describe('applyPriorAdjustments (ADR-004 Part 9)', () => {
    it('overrides routing for a category when prior adjustment applied', async () => {
      const router = new HarnessRouter(accelerator, harnessDb);
      await router.initialize();

      // Without adjustment, "update handler" routes to sonnet (default)
      const before = router.route({ taskDescription: 'update handler', taskCategory: 'security' });
      expect(before.tier).toBe('sonnet');

      // Apply prior adjustment: security → opus
      router.applyPriorAdjustments([{
        category: 'security',
        suggestedModel: 'claude-opus-4-6',
        claudeWinRate: 0.75,
        qualityDelta: 0.2,
      }]);

      // After adjustment, security category routes to opus
      const after = router.route({ taskDescription: 'update handler', taskCategory: 'security' });
      expect(after.model).toBe('claude-opus-4-6');
      expect(after.tier).toBe('opus');
      expect(after.reason).toBe('prior-override:security');
      expect(after.confidence).toBe(0.6);
    });

    it('ignores adjustments with non-positive qualityDelta', async () => {
      const router = new HarnessRouter(accelerator, harnessDb);
      await router.initialize();

      router.applyPriorAdjustments([{
        category: 'coding',
        suggestedModel: 'claude-opus-4-6',
        claudeWinRate: 0.6,
        qualityDelta: 0, // not positive — should be ignored
      }]);

      const result = router.route({ taskDescription: 'update handler', taskCategory: 'coding' });
      // Should fall through to default routing, not override
      expect(result.reason).not.toContain('prior-override');
    });

    it('applies multiple category overrides independently', async () => {
      const router = new HarnessRouter(accelerator, harnessDb);
      await router.initialize();

      router.applyPriorAdjustments([
        { category: 'security', suggestedModel: 'claude-opus-4-6', claudeWinRate: 0.8, qualityDelta: 0.3 },
        { category: 'formatting', suggestedModel: 'claude-haiku-4-5-20251001', claudeWinRate: 0.7, qualityDelta: 0.1 },
      ]);

      const secResult = router.route({ taskDescription: 'do something', taskCategory: 'security' });
      expect(secResult.model).toBe('claude-opus-4-6');

      const fmtResult = router.route({ taskDescription: 'do something', taskCategory: 'formatting' });
      expect(fmtResult.model).toBe('claude-haiku-4-5-20251001');
    });
  });
});
