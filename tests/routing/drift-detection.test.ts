import { describe, it, expect } from 'vitest';
import { DriftDetector } from '../../src/routing/drift-detection.js';

describe('DriftDetector', () => {
  it('generates a canary instruction with a unique nonce', () => {
    const detector = new DriftDetector();
    const canary = detector.generateCanary('session-1');
    expect(canary.instruction).toContain('confirm your assignment');
    expect(canary.nonce).toBeTruthy();
    expect(canary.nonce.length).toBeGreaterThanOrEqual(8);
  });

  it('returns different nonces for different calls', () => {
    const detector = new DriftDetector();
    const c1 = detector.generateCanary('session-1');
    const c2 = detector.generateCanary('session-2');
    expect(c1.nonce).not.toBe(c2.nonce);
  });

  it('verifyCanary returns true when nonce is present in agent output', () => {
    const detector = new DriftDetector();
    const canary = detector.generateCanary('session-1');
    const confirmed = detector.verifyCanary(canary.nonce, `I confirm assignment ${canary.nonce}`);
    expect(confirmed).toBe(true);
  });

  it('verifyCanary returns false when nonce is missing from output', () => {
    const detector = new DriftDetector();
    const canary = detector.generateCanary('session-1');
    const confirmed = detector.verifyCanary(canary.nonce, 'I started working on the task');
    expect(confirmed).toBe(false);
  });

  it('verifyCanary returns false for expired nonce (>60s TTL)', () => {
    const detector = new DriftDetector();
    const canary = detector.generateCanary('session-1');

    // Manually expire the nonce by setting its timestamp in the past
    detector._expireNonceForTest(canary.nonce);

    const confirmed = detector.verifyCanary(canary.nonce, `confirmed ${canary.nonce}`);
    expect(confirmed).toBe(false);
  });

  it('tracks drift rate across multiple verifications', () => {
    const detector = new DriftDetector();

    // 3 confirmed, 1 drifted → 75% completion rate
    for (let i = 0; i < 3; i++) {
      const c = detector.generateCanary(`s-${i}`);
      detector.verifyCanary(c.nonce, `confirmed ${c.nonce}`);
    }
    const drifted = detector.generateCanary('s-3');
    detector.verifyCanary(drifted.nonce, 'no confirmation here');

    const stats = detector.getStats();
    expect(stats.total).toBe(4);
    expect(stats.confirmed).toBe(3);
    expect(stats.drifted).toBe(1);
    expect(stats.completionRate).toBeCloseTo(0.75, 2);
  });

  it('completionRate is 1.0 when no verifications have been made', () => {
    const detector = new DriftDetector();
    expect(detector.getStats().completionRate).toBe(1.0);
  });

  it('canary instruction fits within ~20 tokens', () => {
    const detector = new DriftDetector();
    const canary = detector.generateCanary('session-1');
    // 4 chars/token heuristic → ~80 chars for 20 tokens
    expect(canary.instruction.length).toBeLessThan(120);
  });
});
