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
const DEPTH_ORDER: Record<DepthLevel, number> = { SURFACE: 0, DEEP: 1 };

interface InFlightEntry {
  readonly sessionId: string;
  readonly fileId: string;
  readonly depth: DepthLevel;
  readonly startedAt: number;
  readonly expiresAt: number;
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
   * - skip: identical work already in progress
   * - deepen: same file but deeper analysis requested
   * - queue: same file at same depth, wait
   */
  checkAndRegister(sessionId: string, fileId: string, depth: DepthLevel): DispatchAction {
    this.evictExpired();
    const key = `${sessionId}:${fileId}`;
    const existing = this.findByPrefix(key);

    if (!existing) {
      this.register(sessionId, fileId, depth);
      return 'dispatch';
    }

    if (existing.depth === depth) {
      return 'skip';
    }

    const existingOrder = DEPTH_ORDER[existing.depth];
    const requestedOrder = DEPTH_ORDER[depth];

    if (requestedOrder > existingOrder) {
      // Deeper analysis requested — upgrade
      this.entries.delete(`${key}:${existing.depth}`);
      this.register(sessionId, fileId, depth);
      return 'deepen';
    }

    return 'queue';
  }

  /** Mark a work item as complete. */
  complete(sessionId: string, fileId: string, depth: DepthLevel): boolean {
    const key = `${sessionId}:${fileId}:${depth}`;
    return this.entries.delete(key);
  }

  getActiveCount(): number {
    this.evictExpired();
    return this.entries.size;
  }

  private register(sessionId: string, fileId: string, depth: DepthLevel): void {
    const now = Date.now();
    const key = `${sessionId}:${fileId}:${depth}`;
    this.entries.set(key, {
      sessionId,
      fileId,
      depth,
      startedAt: now,
      expiresAt: now + this.ttlMs,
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
