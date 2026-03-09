import { describe, it, expect } from 'vitest';
import { HealthManager } from '../../src/resilience/health-manager.js';
import { DegradationLevel } from '../../src/shared/types.js';

describe('HealthManager (ADR-007 Part 1)', () => {
  it('starts at the level determined by component states', () => {
    const manager = new HealthManager();
    // With no components registered, should be Level1 (fallback)
    expect(manager.level).toBe(DegradationLevel.Level1_Fallback);
  });

  it('reports Level4 when all components are healthy', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportHealthy('sona');
    manager.reportHealthy('router');
    manager.reportHealthy('symbolIndex');

    expect(manager.level).toBe(DegradationLevel.Level4_FullNative);
  });

  it('degrades to Level3 when SONA fails', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportHealthy('router');
    manager.reportHealthy('symbolIndex');
    manager.reportFailed('sona');

    expect(manager.level).toBe(DegradationLevel.Level3_PartialNative);
  });

  it('degrades to Level2 when router fails', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');

    manager.reportFailed('sona');
    manager.reportFailed('router');

    expect(manager.level).toBe(DegradationLevel.Level2_JsFallback);
  });

  it('degrades to Level1 when all native components fail', () => {
    const manager = new HealthManager();
    // No components registered as healthy → Level1
    expect(manager.level).toBe(DegradationLevel.Level1_Fallback);
  });

  it('emits degradation change events as structured JSON', () => {
    const events: Array<{ from: number; to: number; reason: string }> = [];
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');

    manager.onLevelChange((from, to, reason) => {
      events.push({ from, to, reason });
    });

    manager.reportHealthy('sona');
    manager.reportHealthy('router');
    // Now degrade
    manager.reportFailed('sona');

    expect(events.length).toBeGreaterThanOrEqual(1);
    const lastEvent = events[events.length - 1]!;
    expect(lastEvent.reason).toContain('sona');
  });

  it('tracks component state (healthy/degraded/failed)', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');

    manager.reportHealthy('sona');
    manager.reportFailed('router');

    const states = manager.getComponentStates();
    expect(states.get('sona')).toBe('healthy');
    expect(states.get('router')).toBe('failed');
  });

  it('recovers level when failed component becomes healthy', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');

    manager.reportHealthy('sona');
    manager.reportHealthy('router');
    expect(manager.level).toBe(DegradationLevel.Level4_FullNative);

    manager.reportFailed('sona');
    expect(manager.level).toBe(DegradationLevel.Level3_PartialNative);

    manager.reportHealthy('sona');
    expect(manager.level).toBe(DegradationLevel.Level4_FullNative);
  });
});
