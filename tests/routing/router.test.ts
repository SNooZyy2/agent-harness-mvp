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
});
