import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TrajectoryRecorder } from '../../src/learning/trajectory.js';
import { NativeAccelerator } from '../../src/sidecar/native-accelerator.js';
import { openHarnessDb } from '../../src/shared/db.js';

describe('Background learning (ADR-003 Part 4)', () => {
  let accelerator: NativeAccelerator;
  let harnessDb: ReturnType<typeof openHarnessDb>;
  let recorder: TrajectoryRecorder;

  beforeEach(async () => {
    accelerator = new NativeAccelerator();
    await accelerator.initialize();
    harnessDb = openHarnessDb(':memory:');
    recorder = new TrajectoryRecorder(accelerator, harnessDb);
  });

  afterEach(() => {
    recorder.dispose();
    harnessDb.close();
  });

  it('/learn latency is unaffected by background processing', () => {
    // Record 15 trajectories — should trigger auto-tick at 10
    const times: number[] = [];
    for (let i = 0; i < 15; i++) {
      const start = performance.now();
      recorder.record({
        sessionId: 1,
        taskDescription: `task ${i}`,
        model: 'claude-sonnet-4-6',
        outcome: 'success',
        findingsCount: 2,
        linesAnalyzed: 100,
        totalLines: 200,
      });
      times.push(performance.now() - start);
    }
    // All calls should be fast (< 50ms each for SQLite writes)
    for (const t of times) {
      expect(t).toBeLessThan(50);
    }
  });

  it('auto-ticks SONA every 10 trajectories', () => {
    // Without native SONA, this just verifies the tick logic doesn't crash
    for (let i = 0; i < 12; i++) {
      recorder.record({
        sessionId: 1,
        taskDescription: `task ${i}`,
        model: 'claude-sonnet-4-6',
        outcome: 'success',
      });
    }
    // Should have completed without error (tick at i=10)
    expect(harnessDb.getTrajectoryCount()).toBe(12);
  });

  it('dispose flushes pending learning state', () => {
    recorder.record({
      sessionId: 1,
      taskDescription: 'final task',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
    });

    // dispose should not throw
    recorder.dispose();
    expect(harnessDb.getTrajectoryCount()).toBe(1);
  });
});
