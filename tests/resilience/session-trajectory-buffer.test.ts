import { describe, it, expect } from 'vitest';
import { SessionTrajectoryBuffer } from '../../src/resilience/session-trajectory-buffer.js';

describe('SessionTrajectoryBuffer (ADR-007 Part 3, Layer 2)', () => {
  const mockSona = {
    calls: [] as Array<{ activations: number[]; quality: number }>,
    beginTrajectory(activations: number[]): number {
      const id = this.calls.length;
      this.calls.push({ activations, quality: 0 });
      return id;
    },
    endTrajectory(trajId: number, quality: number): void {
      if (this.calls[trajId]) this.calls[trajId]!.quality = quality;
    },
  };

  it('buffers trajectories per session', () => {
    const buffer = new SessionTrajectoryBuffer();
    buffer.record('session-1', [1, 2, 3], 0.8);
    buffer.record('session-1', [4, 5, 6], 0.7);
    expect(buffer.getBufferedCount('session-1')).toBe(2);
    expect(buffer.getBufferedCount('session-2')).toBe(0);
  });

  it('submits to SONA when avg quality >= 0.5 (default threshold)', () => {
    const buffer = new SessionTrajectoryBuffer();
    const sona = { ...mockSona, calls: [] };
    buffer.record('s1', [1], 0.6);
    buffer.record('s1', [2], 0.8);
    const submitted = buffer.flush('s1', sona);
    expect(submitted).toBe(2);
    expect(sona.calls).toHaveLength(2);
  });

  it('discards when avg quality < 0.5', () => {
    const buffer = new SessionTrajectoryBuffer();
    const sona = { ...mockSona, calls: [] };
    buffer.record('s1', [1], 0.2);
    buffer.record('s1', [2], 0.3);
    const submitted = buffer.flush('s1', sona);
    expect(submitted).toBe(0);
    expect(sona.calls).toHaveLength(0);
  });

  it('quarantine discards all pending trajectories', () => {
    const buffer = new SessionTrajectoryBuffer();
    buffer.record('bad', [1], 0.9);
    buffer.record('bad', [2], 0.8);
    const discarded = buffer.quarantine('bad');
    expect(discarded).toBe(2);
    expect(buffer.getBufferedCount('bad')).toBe(0);
  });

  it('quarantine returns 0 for unknown session', () => {
    const buffer = new SessionTrajectoryBuffer();
    expect(buffer.quarantine('unknown')).toBe(0);
  });

  it('tracks active sessions', () => {
    const buffer = new SessionTrajectoryBuffer();
    buffer.record('s1', [1], 0.5);
    buffer.record('s2', [2], 0.6);
    expect(buffer.getActiveSessions()).toHaveLength(2);
  });

  it('custom quality threshold', () => {
    const buffer = new SessionTrajectoryBuffer(0.8);
    const sona = { ...mockSona, calls: [] };
    buffer.record('s1', [1], 0.6);
    buffer.record('s1', [2], 0.7);
    // avg = 0.65 < 0.8 threshold
    const submitted = buffer.flush('s1', sona);
    expect(submitted).toBe(0);
  });

  it('flush returns 0 for empty session', () => {
    const buffer = new SessionTrajectoryBuffer();
    const sona = { ...mockSona, calls: [] };
    expect(buffer.flush('empty', sona)).toBe(0);
  });
});
