import { DegradationLevel, type ComponentHealth } from '../shared/types.js';

type ComponentState = 'up' | 'degraded' | 'down';
type LevelChangeCallback = (from: DegradationLevel, to: DegradationLevel, reason: string) => void;

/**
 * HealthManager — tracks per-component state and computes overall degradation level (ADR-007 Part 1).
 *
 * Level 4 (Full):     SONA + Router + SymbolIndex + Sidecar
 * Level 3 (Learning): Router + SymbolIndex          [SONA down]
 * Level 2 (Static):   Hardcoded routes + SymbolIndex [Router down]
 * Level 1 (Minimal):  Hardcoded routes + paths       [SymbolIndex down]
 * Level 0 (Bypass):   Sidecar dead                   [Not tracked here]
 */
export class HealthManager {
  private readonly components = new Map<string, ComponentState>();
  private _level: DegradationLevel = DegradationLevel.Minimal;
  private _routingAccuracy = 1.0;
  private _embeddingsValid = true;
  private readonly listeners: LevelChangeCallback[] = [];

  get level(): DegradationLevel { return this._level; }

  registerComponent(name: string): void {
    this.components.set(name, 'down');
  }

  reportHealthy(name: string): void {
    this.components.set(name, 'up');
    this.recomputeLevel(`${name}_recovered`);
  }

  reportFailed(name: string): void {
    this.components.set(name, 'down');
    this.recomputeLevel(`${name}_failed`);
  }

  reportDegraded(name: string): void {
    this.components.set(name, 'degraded');
    this.recomputeLevel(`${name}_degraded`);
  }

  /** Update routing accuracy from the accuracy-gated breaker (ADR-007 K34). */
  updateRoutingAccuracy(accuracy: number): void {
    this._routingAccuracy = accuracy;
    this.recomputeLevel('routing_accuracy_changed');
  }

  /** Update embedding validity from mock detection (ADR-007 Part 2). */
  updateEmbeddingsValid(valid: boolean): void {
    this._embeddingsValid = valid;
    this.recomputeLevel(valid ? 'embeddings_valid' : 'mock_embeddings_detected');
  }

  onLevelChange(callback: LevelChangeCallback): void {
    this.listeners.push(callback);
  }

  getComponentStates(): ReadonlyMap<string, ComponentState> {
    return this.components;
  }

  getComponentHealth(): ComponentHealth {
    return {
      sona: this.components.get('sona') ?? 'down',
      router: this.components.get('router') ?? 'down',
      symbolIndex: this.components.get('symbolIndex') ?? 'down',
      routingAccuracy: this._routingAccuracy,
      embeddingsValid: this._embeddingsValid,
    };
  }

  private recomputeLevel(reason: string): void {
    const prev = this._level;
    const health = this.getComponentHealth();
    const newLevel = computeLevel(health);
    this._level = newLevel;

    if (newLevel !== prev) {
      for (const listener of this.listeners) {
        listener(prev, newLevel, reason);
      }
    }
  }
}

/**
 * ADR-007 §Part 1: Level computation from ComponentHealth.
 *
 * 'down' components remove their capability entirely.
 * 'degraded' components are treated as functionally absent for level purposes —
 * a degraded component cannot be relied on for the level it supports.
 * This ensures the system operates at the highest level its *healthy* components support.
 */
export function computeLevel(health: ComponentHealth): DegradationLevel {
  const isComponentDown = (state: string): boolean => state === 'down' || state === 'degraded';

  // Router down/degraded, invalid embeddings, or poor accuracy → static/minimal
  if (isComponentDown(health.router) || !health.embeddingsValid || health.routingAccuracy < 0.6) {
    if (health.symbolIndex === 'up') return DegradationLevel.Static;
    return DegradationLevel.Minimal;
  }
  // SONA down/degraded → Learning (router still active)
  if (isComponentDown(health.sona)) {
    if (health.symbolIndex === 'up') return DegradationLevel.Learning;
    return DegradationLevel.Minimal;
  }
  // SymbolIndex down/degraded → Minimal
  if (isComponentDown(health.symbolIndex)) return DegradationLevel.Minimal;
  return DegradationLevel.Full;
}

export type { ComponentState };
