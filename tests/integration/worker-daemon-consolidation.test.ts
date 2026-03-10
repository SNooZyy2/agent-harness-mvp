import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { WorkerDaemon, type WorkerDaemonDeps } from '../../src/sidecar/worker-daemon.js';
import { DegradationLevel, type SonaEngineLike, type LearnedPattern } from '../../src/shared/types.js';
import { openHarnessDb, type HarnessDb } from '../../src/shared/db.js';

/**
 * Integration test: Worker daemon consolidates patterns and persists them to SQLite.
 *
 * Uses real SQLite (in-memory :memory:) to verify that the consolidation cycle
 * actually writes pattern data to the sona_patterns table. The SONA engine is
 * a lightweight stub (no native addon), but the DB persistence is real.
 */
describe('WorkerDaemon integration — pattern consolidation with real DB', () => {
  let db: HarnessDb;

  beforeEach(() => {
    vi.useFakeTimers();
    db = openHarnessDb(':memory:');
  });

  afterEach(() => {
    vi.useRealTimers();
    db.close();
  });

  /** Create a minimal SONA stub that produces patterns on tick(). */
  function createSonaStub(): { sona: SonaEngineLike; patterns: LearnedPattern[] } {
    let tickCount = 0;
    const patterns: LearnedPattern[] = [];
    const sona: SonaEngineLike = {
      beginTrajectory: vi.fn().mockReturnValue(1),
      endTrajectory: vi.fn(),
      tick: vi.fn().mockImplementation(() => {
        tickCount++;
        patterns.push({
          patternId: tickCount,
          centroid: new Float32Array([tickCount * 0.1, tickCount * 0.2]),
          confidence: 0.7 + tickCount * 0.05,
          successCount: tickCount * 2,
          label: `pattern-${tickCount}`,
        });
      }),
      forceLearn: vi.fn(),
      flush: vi.fn(),
      getStats: vi.fn().mockReturnValue('{}'),
      getPatterns: vi.fn().mockImplementation(() => [...patterns]),
      isEnabled: vi.fn().mockReturnValue(true),
    };
    return { sona, patterns };
  }

  it('consolidates patterns and persists them to sona_patterns table', () => {
    const { sona } = createSonaStub();

    // onConsolidation writes patterns extracted by SONA to the real DB
    const onConsolidation = vi.fn().mockImplementation(() => {
      const extracted = sona.getPatterns();
      for (const p of extracted) {
        db.db.prepare(
          `INSERT OR REPLACE INTO sona_patterns (pattern_id, centroid, confidence, success_count, label)
           VALUES (?, ?, ?, ?, ?)`
        ).run(p.patternId, Buffer.from(p.centroid.buffer), p.confidence, p.successCount, p.label);
      }
    });

    const deps: WorkerDaemonDeps = {
      getSonaEngine: () => sona,
      getHealthLevel: () => DegradationLevel.Full,
      getInFlightCount: () => 0,
      onConsolidation,
    };

    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });
    worker.start();

    // Trigger one consolidation cycle
    vi.advanceTimersByTime(1000);

    // Verify SONA was ticked and callback was invoked
    expect(sona.tick).toHaveBeenCalledTimes(1);
    expect(onConsolidation).toHaveBeenCalledTimes(1);

    // Verify pattern was persisted to real SQLite
    const rows = db.db.prepare('SELECT * FROM sona_patterns ORDER BY pattern_id').all() as Array<{
      pattern_id: number; confidence: number; success_count: number; label: string;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.pattern_id).toBe(1);
    expect(rows[0]!.confidence).toBeCloseTo(0.75, 2);
    expect(rows[0]!.success_count).toBe(2);
    expect(rows[0]!.label).toBe('pattern-1');

    worker.stop();
  });

  it('multiple consolidation cycles accumulate patterns in the DB', () => {
    const { sona } = createSonaStub();

    const onConsolidation = vi.fn().mockImplementation(() => {
      const extracted = sona.getPatterns();
      for (const p of extracted) {
        db.db.prepare(
          `INSERT OR REPLACE INTO sona_patterns (pattern_id, centroid, confidence, success_count, label)
           VALUES (?, ?, ?, ?, ?)`
        ).run(p.patternId, Buffer.from(p.centroid.buffer), p.confidence, p.successCount, p.label);
      }
    });

    const deps: WorkerDaemonDeps = {
      getSonaEngine: () => sona,
      getHealthLevel: () => DegradationLevel.Full,
      getInFlightCount: () => 0,
      onConsolidation,
    };

    const worker = new WorkerDaemon(deps, { intervalMs: 1000 });
    worker.start();

    // 3 consolidation cycles
    vi.advanceTimersByTime(3000);

    expect(sona.tick).toHaveBeenCalledTimes(3);
    expect(onConsolidation).toHaveBeenCalledTimes(3);

    // All 3 patterns persisted to real SQLite
    const count = db.getPatternCount();
    expect(count).toBe(3);

    // Verify individual pattern data
    const rows = db.db.prepare('SELECT * FROM sona_patterns ORDER BY pattern_id').all() as Array<{
      pattern_id: number; label: string; confidence: number; success_count: number;
    }>;
    expect(rows[0]!.label).toBe('pattern-1');
    expect(rows[1]!.label).toBe('pattern-2');
    expect(rows[2]!.label).toBe('pattern-3');
    expect(rows[2]!.confidence).toBeCloseTo(0.85, 2);
    expect(rows[2]!.success_count).toBe(6);

    worker.stop();
  });

  it('patterns survive across consolidateNow() and are queryable from DB', () => {
    const { sona } = createSonaStub();

    const onConsolidation = vi.fn().mockImplementation(() => {
      const extracted = sona.getPatterns();
      for (const p of extracted) {
        db.db.prepare(
          `INSERT OR REPLACE INTO sona_patterns (pattern_id, centroid, confidence, success_count, label)
           VALUES (?, ?, ?, ?, ?)`
        ).run(p.patternId, Buffer.from(p.centroid.buffer), p.confidence, p.successCount, p.label);
      }
    });

    const deps: WorkerDaemonDeps = {
      getSonaEngine: () => sona,
      getHealthLevel: () => DegradationLevel.Full,
      getInFlightCount: () => 0,
      onConsolidation,
    };

    const worker = new WorkerDaemon(deps, { intervalMs: 60000 });

    // Manual trigger (bypasses staggering)
    worker.consolidateNow();

    // Verify DB has the pattern and it's queryable
    const row = db.db.prepare(
      "SELECT * FROM sona_patterns WHERE label = 'pattern-1'"
    ).get() as { pattern_id: number; confidence: number } | undefined;
    expect(row).toBeDefined();
    expect(row!.pattern_id).toBe(1);
    expect(row!.confidence).toBeCloseTo(0.75, 2);

    // getPatternCount helper works with real DB
    expect(db.getPatternCount()).toBe(1);
  });
});
