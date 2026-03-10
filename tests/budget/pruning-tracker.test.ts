import { describe, it, expect } from 'vitest';
import { PruningTracker } from '../../src/budget/pruning-tracker.js';

describe('PruningTracker', () => {
  it('returns Phase 1 prunable sections when sidecar is running', () => {
    const tracker = new PruningTracker();
    const sections = tracker.getPrunableSections(1);
    expect(sections.length).toBeGreaterThanOrEqual(1);
    expect(sections.some(s => s.name === '3-Tier Model Routing')).toBe(true);
  });

  it('Phase 1 sections total ~300 tokens', () => {
    const tracker = new PruningTracker();
    const sections = tracker.getPrunableSections(1);
    const total = sections.reduce((sum, s) => sum + s.estimatedTokens, 0);
    expect(total).toBeGreaterThanOrEqual(200);
    expect(total).toBeLessThanOrEqual(400);
  });

  it('Phase 2 includes Phase 1 sections plus routing authority', () => {
    const tracker = new PruningTracker();
    const p1 = tracker.getPrunableSections(1);
    const p2 = tracker.getPrunableSections(2);
    expect(p2.length).toBeGreaterThan(p1.length);
    expect(p2.some(s => s.name === 'Model Routing Authority')).toBe(true);
  });

  it('Phase 2 sections total ~800 tokens', () => {
    const tracker = new PruningTracker();
    const sections = tracker.getPrunableSections(2);
    const total = sections.reduce((sum, s) => sum + s.estimatedTokens, 0);
    expect(total).toBeGreaterThanOrEqual(600);
    expect(total).toBeLessThanOrEqual(1000);
  });

  it('Phase 3+ includes swarm sections', () => {
    const tracker = new PruningTracker();
    const sections = tracker.getPrunableSections(3);
    expect(sections.some(s => s.name === 'Swarm Activation Rules')).toBe(true);
    const total = sections.reduce((sum, s) => sum + s.estimatedTokens, 0);
    expect(total).toBeGreaterThanOrEqual(1500);
  });

  it('estimateSavings returns total token savings for a phase', () => {
    const tracker = new PruningTracker();
    const savings = tracker.estimateSavings(2);
    expect(savings).toBeGreaterThanOrEqual(600);
    expect(savings).toBeLessThanOrEqual(1000);
  });

  it('sections have required fields', () => {
    const tracker = new PruningTracker();
    const sections = tracker.getPrunableSections(1);
    for (const s of sections) {
      expect(s.name).toBeTruthy();
      expect(s.estimatedTokens).toBeGreaterThan(0);
      expect(s.phase).toBeGreaterThanOrEqual(1);
      expect(s.reason).toBeTruthy();
    }
  });
});
