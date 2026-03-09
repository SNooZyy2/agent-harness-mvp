import { DegradationLevel } from '../shared/types.js';

export type ComponentState = 'healthy' | 'degraded' | 'failed';
type LevelChangeCallback = (from: DegradationLevel, to: DegradationLevel, reason: string) => void;

/**
 * HealthManager — tracks per-component state and computes overall degradation level (ADR-007 Part 1).
 *
 * Level 4 (Full):     SONA + Router + SymbolIndex
 * Level 3 (Learning): Router + SymbolIndex          [SONA down]
 * Level 2 (Static):   Hardcoded routes              [Router down]
 * Level 1 (Minimal):  Fallback only                 [All native down]
 * Level 0 (Bypass):   Sidecar dead                  [Not tracked here]
 */
export class HealthManager {
  private readonly components = new Map<string, ComponentState>();
  private _level: DegradationLevel = DegradationLevel.Level1_Fallback;
  private readonly listeners: LevelChangeCallback[] = [];

  get level(): DegradationLevel { return this._level; }

  registerComponent(name: string): void {
    this.components.set(name, 'failed');
  }

  reportHealthy(name: string): void {
    this.components.set(name, 'healthy');
    this.recomputeLevel(`${name}_recovered`);
  }

  reportFailed(name: string): void {
    this.components.set(name, 'failed');
    this.recomputeLevel(`${name}_failed`);
  }

  reportDegraded(name: string): void {
    this.components.set(name, 'degraded');
    this.recomputeLevel(`${name}_degraded`);
  }

  onLevelChange(callback: LevelChangeCallback): void {
    this.listeners.push(callback);
  }

  getComponentStates(): ReadonlyMap<string, ComponentState> {
    return this.components;
  }

  private recomputeLevel(reason: string): void {
    const prev = this._level;
    const healthy = new Set<string>();

    for (const [name, state] of this.components) {
      if (state === 'healthy') healthy.add(name);
    }

    let newLevel: DegradationLevel;

    if (healthy.has('sona') && healthy.has('router')) {
      newLevel = DegradationLevel.Level4_FullNative;
    } else if (healthy.has('router')) {
      newLevel = DegradationLevel.Level3_PartialNative;
    } else if (this.components.size > 0) {
      // Sidecar is running with registered components — use JS fallback
      newLevel = DegradationLevel.Level2_JsFallback;
    } else {
      // No components registered at all
      newLevel = DegradationLevel.Level1_Fallback;
    }

    this._level = newLevel;

    if (newLevel !== prev) {
      for (const listener of this.listeners) {
        listener(prev, newLevel, reason);
      }
    }
  }
}
