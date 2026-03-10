/**
 * In-Flight Registry — D13 Layer 1 (ADR-004 Part 6).
 *
 * In-memory Map keyed by `${sessionId}:${fileId}:${depth}`.
 * Tracks work currently being processed to avoid duplicate dispatches.
 * Actions: dispatch, skip, queue, deepen.
 * TTL-based eviction prevents stale entries from blocking.
 */

const DEFAULT_TTL_MS = 120_000; // 2 minutes

type DepthLevel = 'SURFACE' | 'DEEP';
type WorkUnitStatus = 'in-flight' | 'completed' | 'failed';
const DEPTH_ORDER: Record<DepthLevel, number> = { SURFACE: 0, DEEP: 1 };

let nextId = 0;
function generateId(): string {
  return `wu-${Date.now()}-${++nextId}`;
}

interface InFlightEntry {
  readonly id: string;
  readonly agentId: string;
  readonly sessionId: number;
  readonly fileId: number;
  readonly depth: DepthLevel;
  readonly startedAt: number;
  readonly expiresAt: number;
  status: WorkUnitStatus;
}

type DispatchAction = 'dispatch' | 'skip' | 'queue' | 'deepen';

export class InFlightRegistry {
  private readonly entries = new Map<string, InFlightEntry>();
  private readonly ttlMs: number;

  constructor(ttlMs = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  /**
   * Check what action to take for a given work item.
   * - dispatch: no existing work, go ahead
   * - skip: identical work already in progress or completed at equal/greater depth
   * - deepen: same file but deeper analysis requested
   * - queue: same file at same depth, wait
   *
   * Accepts string or number for sessionId/fileId for backward compatibility.
   */
  checkAndRegister(
    sessionId: string | number,
    fileId: string | number,
    depth: DepthLevel,
    agentId = '',
  ): DispatchAction {
    this.evictExpired();
    const key = `${sessionId}:${fileId}`;
    const existing = this.findByPrefix(key);

    if (!existing) {
      this.register(sessionId, fileId, depth, agentId);
      return 'dispatch';
    }

    // Skip if completed at equal or greater depth (ADR-004 D13)
    if (existing.status === 'completed') {
      const existingOrder = DEPTH_ORDER[existing.depth];
      const requestedOrder = DEPTH_ORDER[depth];
      if (existingOrder >= requestedOrder) return 'skip';
      // Completed at lesser depth, allow deepening
      this.entries.delete(`${key}:${existing.depth}`);
      this.register(sessionId, fileId, depth, agentId);
      return 'deepen';
    }

    if (existing.depth === depth) {
      if (existing.status === 'in-flight') return 'queue';
      // Failed — allow retry
      this.entries.delete(`${key}:${existing.depth}`);
      this.register(sessionId, fileId, depth, agentId);
      return 'dispatch';
    }

    const existingOrder = DEPTH_ORDER[existing.depth];
    const requestedOrder = DEPTH_ORDER[depth];

    if (requestedOrder > existingOrder) {
      // Deeper analysis requested — upgrade
      this.entries.delete(`${key}:${existing.depth}`);
      this.register(sessionId, fileId, depth, agentId);
      return 'deepen';
    }

    return 'queue';
  }

  /** Mark a work item as complete with explicit status (ADR-004 D13). */
  complete(
    sessionId: string | number,
    fileId: string | number,
    depth: DepthLevel,
    status: 'completed' | 'failed' = 'completed',
  ): boolean {
    const key = `${sessionId}:${fileId}:${depth}`;
    const entry = this.entries.get(key);
    if (!entry) return false;
    entry.status = status;
    return true;
  }

  getActiveCount(): number {
    this.evictExpired();
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.status === 'in-flight') count++;
    }
    return count;
  }

  private register(
    sessionId: string | number,
    fileId: string | number,
    depth: DepthLevel,
    agentId: string,
  ): void {
    const now = Date.now();
    const key = `${sessionId}:${fileId}:${depth}`;
    this.entries.set(key, {
      id: generateId(),
      agentId,
      sessionId: typeof sessionId === 'number' ? sessionId : 0,
      fileId: typeof fileId === 'number' ? fileId : 0,
      depth,
      startedAt: now,
      expiresAt: now + this.ttlMs,
      status: 'in-flight',
    });
  }

  private findByPrefix(prefix: string): InFlightEntry | null {
    for (const [key, entry] of this.entries) {
      if (key.startsWith(prefix + ':')) return entry;
    }
    return null;
  }

  private evictExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (now > entry.expiresAt) {
        this.entries.delete(key);
      }
    }
  }
}
