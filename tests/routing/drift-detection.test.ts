import { describe, it, expect } from 'vitest';
import { DriftDetector } from '../../src/routing/drift-detection.js';

describe('DriftDetector (ADR-004 Part 5)', () => {
  it('creates canary with unique nonce', () => {
    const detector = new DriftDetector();
    const c1 = detector.createCanary('task 1');
    const c2 = detector.createCanary('task 2');
    expect(c1.nonce).not.toBe(c2.nonce);
    expect(c1.nonce).toHaveLength(16);
  });

  it('canary instruction includes nonce and expected text', () => {
    const detector = new DriftDetector();
    const canary = detector.createCanary('analyze code');
    expect(canary.instruction).toContain('Before starting work, confirm your assignment');
    expect(canary.instruction).toContain(`nonce:${canary.nonce}`);
  });

  it('verifying valid nonce returns confirmed', () => {
    const detector = new DriftDetector();
    const canary = detector.createCanary('task');
    expect(detector.verifyCanary(canary.nonce)).toBe('confirmed');
  });

  it('verifying unknown nonce returns unknown', () => {
    const detector = new DriftDetector();
    expect(detector.verifyCanary('nonexistent')).toBe('unknown');
  });

  it('verifying same nonce twice returns unknown (consumed)', () => {
    const detector = new DriftDetector();
    const canary = detector.createCanary('task');
    detector.verifyCanary(canary.nonce);
    expect(detector.verifyCanary(canary.nonce)).toBe('unknown');
  });

  it('tracks stats: confirmed and drifted counts', () => {
    const detector = new DriftDetector();
    const c1 = detector.createCanary('task 1');
    const c2 = detector.createCanary('task 2');
    detector.verifyCanary(c1.nonce);
    // c2 left unverified — will be counted when evicted

    const stats = detector.getStats();
    expect(stats.confirmed).toBe(1);
    expect(stats.total).toBeGreaterThanOrEqual(1);
  });

  it('completion rate is confirmed / total', () => {
    const detector = new DriftDetector();
    const c1 = detector.createCanary('task 1');
    const c2 = detector.createCanary('task 2');
    detector.verifyCanary(c1.nonce);
    detector.verifyCanary(c2.nonce);
    expect(detector.getStats().completionRate).toBe(1.0);
  });

  it('stats are empty initially', () => {
    const detector = new DriftDetector();
    const stats = detector.getStats();
    expect(stats.total).toBe(0);
    expect(stats.confirmed).toBe(0);
    expect(stats.drifted).toBe(0);
    expect(stats.completionRate).toBe(0);
  });
});
