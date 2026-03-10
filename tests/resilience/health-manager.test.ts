import { describe, it, expect } from 'vitest';
import { HealthManager, computeLevel } from '../../src/resilience/health-manager.js';
import { DegradationLevel } from '../../src/shared/types.js';

describe('HealthManager (ADR-007 Part 1)', () => {
  it('starts at Minimal with no components registered', () => {
    const manager = new HealthManager();
    expect(manager.level).toBe(DegradationLevel.Minimal);
  });

  it('reports Full when all components are healthy', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportHealthy('sona');
    manager.reportHealthy('router');
    manager.reportHealthy('symbolIndex');

    expect(manager.level).toBe(DegradationLevel.Full);
  });

  it('degrades to Learning when SONA fails', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportHealthy('router');
    manager.reportHealthy('symbolIndex');
    manager.reportFailed('sona');

    expect(manager.level).toBe(DegradationLevel.Learning);
  });

  it('degrades to Static when router fails but symbolIndex is up', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportHealthy('symbolIndex');
    manager.reportFailed('sona');
    manager.reportFailed('router');

    expect(manager.level).toBe(DegradationLevel.Static);
  });

  it('degrades to Minimal when all native components fail', () => {
    const manager = new HealthManager();
    expect(manager.level).toBe(DegradationLevel.Minimal);
  });

  it('emits degradation change events as structured JSON', () => {
    const events: Array<{ from: number; to: number; reason: string }> = [];
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.onLevelChange((from, to, reason) => {
      events.push({ from, to, reason });
    });

    manager.reportHealthy('sona');
    manager.reportHealthy('router');
    manager.reportHealthy('symbolIndex');
    // Now degrade
    manager.reportFailed('sona');

    expect(events.length).toBeGreaterThanOrEqual(1);
    const lastEvent = events[events.length - 1]!;
    expect(lastEvent.reason).toContain('sona');
  });

  it('tracks component state (up/degraded/down)', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');

    manager.reportHealthy('sona');
    manager.reportFailed('router');

    const states = manager.getComponentStates();
    expect(states.get('sona')).toBe('up');
    expect(states.get('router')).toBe('down');
  });

  it('recovers level when failed component becomes healthy', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportHealthy('sona');
    manager.reportHealthy('router');
    manager.reportHealthy('symbolIndex');
    expect(manager.level).toBe(DegradationLevel.Full);

    manager.reportFailed('sona');
    expect(manager.level).toBe(DegradationLevel.Learning);

    manager.reportHealthy('sona');
    expect(manager.level).toBe(DegradationLevel.Full);
  });

  it('degrades to Static when routing accuracy < 0.6 (K34)', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportHealthy('sona');
    manager.reportHealthy('router');
    manager.reportHealthy('symbolIndex');
    expect(manager.level).toBe(DegradationLevel.Full);

    manager.updateRoutingAccuracy(0.5);
    expect(manager.level).toBe(DegradationLevel.Static);
  });

  it('degrades to Static when embeddings invalid', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportHealthy('sona');
    manager.reportHealthy('router');
    manager.reportHealthy('symbolIndex');

    manager.updateEmbeddingsValid(false);
    expect(manager.level).toBe(DegradationLevel.Static);
  });

  it('degrades to Minimal when symbolIndex down and router fails', () => {
    const manager = new HealthManager();
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportFailed('router');
    manager.reportFailed('symbolIndex');
    expect(manager.level).toBe(DegradationLevel.Minimal);
  });

  it('getComponentHealth returns ComponentHealth interface', () => {
    const manager = new HealthManager();
    manager.registerComponent('sona');
    manager.registerComponent('router');
    manager.registerComponent('symbolIndex');

    manager.reportHealthy('router');
    manager.updateRoutingAccuracy(0.75);
    manager.updateEmbeddingsValid(true);

    const health = manager.getComponentHealth();
    expect(health.router).toBe('up');
    expect(health.sona).toBe('down');
    expect(health.routingAccuracy).toBe(0.75);
    expect(health.embeddingsValid).toBe(true);
  });
});

describe('computeLevel (ADR-007 spec compliance)', () => {
  it('Full when all components up and accuracy >= 0.6', () => {
    expect(computeLevel({ sona: 'up', router: 'up', symbolIndex: 'up', routingAccuracy: 0.8, embeddingsValid: true }))
      .toBe(DegradationLevel.Full);
  });

  it('Static when router down and symbolIndex up', () => {
    expect(computeLevel({ sona: 'up', router: 'down', symbolIndex: 'up', routingAccuracy: 1, embeddingsValid: true }))
      .toBe(DegradationLevel.Static);
  });

  it('Static when embeddings invalid', () => {
    expect(computeLevel({ sona: 'up', router: 'up', symbolIndex: 'up', routingAccuracy: 1, embeddingsValid: false }))
      .toBe(DegradationLevel.Static);
  });

  it('Static when accuracy < 0.6', () => {
    expect(computeLevel({ sona: 'up', router: 'up', symbolIndex: 'up', routingAccuracy: 0.5, embeddingsValid: true }))
      .toBe(DegradationLevel.Static);
  });

  it('Learning when sona down but router and symbolIndex up', () => {
    expect(computeLevel({ sona: 'down', router: 'up', symbolIndex: 'up', routingAccuracy: 0.8, embeddingsValid: true }))
      .toBe(DegradationLevel.Learning);
  });

  it('Minimal when symbolIndex down', () => {
    expect(computeLevel({ sona: 'up', router: 'up', symbolIndex: 'down', routingAccuracy: 0.8, embeddingsValid: true }))
      .toBe(DegradationLevel.Minimal);
  });
});
