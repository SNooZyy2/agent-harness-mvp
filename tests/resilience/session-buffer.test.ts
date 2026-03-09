import { describe, it, expect, beforeEach } from 'vitest';
import { SessionTrajectoryBuffer } from '../../src/resilience/session-buffer.js';

describe('SessionTrajectoryBuffer', () => {
  let buffer: SessionTrajectoryBuffer;

  beforeEach(() => {
    buffer = new SessionTrajectoryBuffer();
  });

  it('records trajectories per session', () => {
    buffer.record('s1', { quality: 0.8, description: 'task-1' });
    buffer.record('s1', { quality: 0.6, description: 'task-2' });
    expect(buffer.getCount('s1')).toBe(2);
  });

  it('flush returns trajectories when session quality ≥ threshold', () => {
    buffer.record('s1', { quality: 0.8, description: 'task-1' });
    buffer.record('s1', { quality: 0.7, description: 'task-2' });
    const result = buffer.flush('s1', 0.5);
    expect(result.submitted).toBe(2);
    expect(result.trajectories.length).toBe(2);
  });

  it('flush discards trajectories when session quality < threshold', () => {
    buffer.record('s1', { quality: 0.2, description: 'task-1' });
    buffer.record('s1', { quality: 0.3, description: 'task-2' });
    const result = buffer.flush('s1', 0.5);
    expect(result.submitted).toBe(0);
    expect(result.discarded).toBe(2);
  });

  it('quarantine discards all trajectories without quality check', () => {
    buffer.record('s1', { quality: 0.9, description: 'task-1' });
    buffer.record('s1', { quality: 0.8, description: 'task-2' });
    const discarded = buffer.quarantine('s1');
    expect(discarded).toBe(2);
    expect(buffer.getCount('s1')).toBe(0);
  });

  it('sessions are independent', () => {
    buffer.record('s1', { quality: 0.8, description: 'task-1' });
    buffer.record('s2', { quality: 0.2, description: 'task-2' });
    const r1 = buffer.flush('s1', 0.5);
    const r2 = buffer.flush('s2', 0.5);
    expect(r1.submitted).toBe(1);
    expect(r2.submitted).toBe(0);
  });

  it('flush cleans up session', () => {
    buffer.record('s1', { quality: 0.8, description: 'task-1' });
    buffer.flush('s1', 0.5);
    expect(buffer.getCount('s1')).toBe(0);
  });

  it('getSessionIds returns active sessions', () => {
    buffer.record('s1', { quality: 0.8, description: 'task-1' });
    buffer.record('s2', { quality: 0.7, description: 'task-2' });
    const ids = buffer.getSessionIds();
    expect(ids).toContain('s1');
    expect(ids).toContain('s2');
  });
});
