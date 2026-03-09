import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TrajectoryRecorder, computeQuality } from '../../src/learning/trajectory.js';
import { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';
import { openHarnessDb } from '../../src/shared/db.js';
import type { HarnessDb, LearnRequest } from '../../src/shared/types.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('computeQuality', () => {
  it('computes max quality for high findings + full depth + high severity', () => {
    const q = computeQuality({
      sessionId: 1,
      taskDescription: 'test',
      model: 'sonnet',
      outcome: 'success',
      findingsCount: 5,
      linesAnalyzed: 500,
      totalLines: 500,
      hasHighSeverity: true,
    });
    expect(q).toBe(1); // 0.5*1 + 0.3*1 + 0.2*1 = 1.0
  });

  it('computes zero quality for failure with no findings', () => {
    const q = computeQuality({
      sessionId: 1,
      taskDescription: 'test',
      model: 'sonnet',
      outcome: 'failure',
      findingsCount: 0,
      linesAnalyzed: 0,
      totalLines: 100,
    });
    // (0.5*0 + 0.3*0 + 0.2*0) * 0.2 = 0
    expect(q).toBe(0);
  });

  it('applies outcome modifiers correctly', () => {
    const base: LearnRequest = {
      sessionId: 1,
      taskDescription: 'test',
      model: 'sonnet',
      outcome: 'success',
      findingsCount: 3,
      linesAnalyzed: 100,
      totalLines: 200,
    };

    const success = computeQuality({ ...base, outcome: 'success' });
    const partial = computeQuality({ ...base, outcome: 'partial' });
    const escalated = computeQuality({ ...base, outcome: 'escalated' });
    const failure = computeQuality({ ...base, outcome: 'failure' });

    expect(success).toBeGreaterThan(partial);
    expect(partial).toBeGreaterThan(escalated);
    expect(escalated).toBeGreaterThan(failure);
  });

  it('clamps quality to [0, 1] range', () => {
    const q = computeQuality({
      sessionId: 1,
      taskDescription: 'test',
      model: 'sonnet',
      outcome: 'success',
      findingsCount: 100,
      linesAnalyzed: 10000,
      totalLines: 100,
      hasHighSeverity: true,
    });
    expect(q).toBeLessThanOrEqual(1);
    expect(q).toBeGreaterThanOrEqual(0);
  });

  it('uses default depth of 0.5 when totalLines not provided', () => {
    const q = computeQuality({
      sessionId: 1,
      taskDescription: 'test',
      model: 'sonnet',
      outcome: 'success',
      findingsCount: 3,
    });
    // 0.5*1 + 0.3*0.5 + 0.2*0 = 0.65
    expect(q).toBe(0.65);
  });
});

describe('TrajectoryRecorder', () => {
  let accelerator: NativeAccelerator;
  let harnessDb: HarnessDb;
  let recorder: TrajectoryRecorder;
  let dir: string;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trajectory-test-'));
    accelerator = new NativeAccelerator();
    await accelerator.initialize();
    harnessDb = openHarnessDb(path.join(dir, 'harness.db'));
    recorder = new TrajectoryRecorder(accelerator, harnessDb);
  });

  afterEach(() => {
    recorder.dispose();
    harnessDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('records trajectory to harness.db', () => {
    const result = recorder.record({
      sessionId: 1,
      taskDescription: 'analyze auth module',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
      findingsCount: 2,
    });

    expect(result.trajectoryId).toBeGreaterThan(0);
    expect(result.quality).toBeGreaterThan(0);

    // Verify in DB
    const row = harnessDb.db.prepare(
      'SELECT * FROM sona_trajectories WHERE trajectory_id = ?'
    ).get(result.trajectoryId) as Record<string, unknown>;
    expect(row.task_description).toBe('analyze auth module');
    expect(row.model).toBe('claude-sonnet-4-6');
  });

  it('records divergence when recommended != actual model', () => {
    const result = recorder.record({
      sessionId: 1,
      taskDescription: 'code review',
      model: 'claude-opus-4-6',
      recommendedModel: 'claude-sonnet-4-6',
      outcome: 'success',
    });

    expect(result.divergence).toBe(true);

    // Verify routing_decisions table
    const decision = harnessDb.db.prepare(
      'SELECT * FROM routing_decisions WHERE trajectory_id = ?'
    ).get(result.trajectoryId) as Record<string, unknown>;
    expect(decision.diverged).toBe(1);
    expect(decision.recommended_model).toBe('claude-sonnet-4-6');
    expect(decision.actual_model).toBe('claude-opus-4-6');

    // Verify routing_divergences table
    const divergence = harnessDb.db.prepare(
      'SELECT * FROM routing_divergences WHERE session_id = 1'
    ).get() as Record<string, unknown>;
    expect(divergence).toBeDefined();
  });

  it('records no divergence when models match', () => {
    const result = recorder.record({
      sessionId: 1,
      taskDescription: 'implement feature',
      model: 'claude-sonnet-4-6',
      recommendedModel: 'claude-sonnet-4-6',
      outcome: 'success',
    });

    expect(result.divergence).toBe(false);
  });

  it('increments trajectory count in DB', () => {
    recorder.record({
      sessionId: 1,
      taskDescription: 'task 1',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
    });
    recorder.record({
      sessionId: 1,
      taskDescription: 'task 2',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
    });

    expect(harnessDb.getTrajectoryCount()).toBe(2);
  });

  it('uses SONA engine when available', () => {
    const sonaStats = recorder.getSonaStats();
    if (accelerator.getNativeModule('sona')) {
      expect(sonaStats).not.toBeNull();
      expect(sonaStats!.trajectories_buffered).toBeDefined();
    }
  });

  it('records trajectory even when SONA is unavailable', () => {
    // Even with no SONA, DB recording should work
    const result = recorder.record({
      sessionId: 1,
      taskDescription: 'fallback test',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
    });

    expect(result.trajectoryId).toBeGreaterThan(0);
    expect(harnessDb.getTrajectoryCount()).toBe(1);
  });
});
