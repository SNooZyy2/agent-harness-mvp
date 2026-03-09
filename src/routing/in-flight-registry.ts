type Depth = 'SURFACE' | 'DEEP';
type WorkStatus = 'in-flight' | 'completed' | 'failed';

export interface WorkUnit {
  readonly agentId: string;
  readonly sessionId: number;
  readonly fileId: number;
  readonly depth: Depth;
  readonly startedAt: number;
  status: WorkStatus;
  completedAt?: number;
}

interface CheckResult {
  readonly action: 'dispatch' | 'skip' | 'queue' | 'deepen';
  readonly existingAgentId?: string;
}

const DEPTH_ORDER: Record<Depth, number> = { SURFACE: 0, DEEP: 1 };
const DEFAULT_TTL_MS = 300_000; // 5 minutes for completed entries

/**
 * InFlightRegistry — prevents duplicate work dispatching (ADR-004 Part 6).
 *
 * In-memory Map keyed by `${sessionId}:${fileId}:${depth}`.
 * - Completed at equal-or-greater depth → skip
 * - In-flight → queue
 * - Completed at lesser depth → deepen
 * - Failed → allow re-dispatch
 */
export class InFlightRegistry {
  private readonly units = new Map<string, WorkUnit>();
  private readonly agentToKey = new Map<string, string>();
  private readonly ttlMs: number;

  constructor(ttlMs: number = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  check(sessionId: number, fileId: number, depth: Depth): CheckResult {
    // First check the exact depth requested
    const exactKey = `${sessionId}:${fileId}:${depth}`;
    const exactUnit = this.units.get(exactKey);
    if (exactUnit) {
      if (exactUnit.status === 'in-flight') {
        return { action: 'queue', existingAgentId: exactUnit.agentId };
      }
      if (exactUnit.status === 'completed') {
        return { action: 'skip' };
      }
      // failed — fall through to allow re-dispatch
    }

    // Check other depths for this session+file
    for (const d of ['SURFACE', 'DEEP'] as const) {
      if (d === depth) continue; // already checked above
      const key = `${sessionId}:${fileId}:${d}`;
      const unit = this.units.get(key);
      if (!unit || unit.status === 'failed') continue;

      if (unit.status === 'in-flight') {
        return { action: 'queue', existingAgentId: unit.agentId };
      }

      // completed at other depth
      if (DEPTH_ORDER[d] >= DEPTH_ORDER[depth]) {
        return { action: 'skip' };
      }
    }

    // Check if there's a completed SURFACE and we want DEEP → deepen
    if (depth === 'DEEP') {
      const surfaceKey = `${sessionId}:${fileId}:SURFACE`;
      const surfaceUnit = this.units.get(surfaceKey);
      if (surfaceUnit?.status === 'completed') {
        return { action: 'deepen' };
      }
    }

    return { action: 'dispatch' };
  }

  register(sessionId: number, fileId: number, depth: Depth, agentId: string): void {
    const key = `${sessionId}:${fileId}:${depth}`;
    const unit: WorkUnit = {
      agentId,
      sessionId,
      fileId,
      depth,
      startedAt: Date.now(),
      status: 'in-flight',
    };
    this.units.set(key, unit);
    this.agentToKey.set(agentId, key);
  }

  complete(agentId: string, status: 'completed' | 'failed'): void {
    const key = this.agentToKey.get(agentId);
    if (!key) return;
    const unit = this.units.get(key);
    if (!unit) return;
    unit.status = status;
    unit.completedAt = Date.now();
  }

  evictExpired(): void {
    const now = Date.now();
    for (const [key, unit] of this.units) {
      if (unit.completedAt && now - unit.completedAt > this.ttlMs) {
        this.units.delete(key);
        this.agentToKey.delete(unit.agentId);
      }
    }
  }

  getInFlightCount(): number {
    let count = 0;
    for (const unit of this.units.values()) {
      if (unit.status === 'in-flight') count++;
    }
    return count;
  }

  size(): number {
    return this.units.size;
  }
}
