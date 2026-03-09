const DEFAULT_TTL_MS = 60_000;

/**
 * EventDedup — Set<eventId> with TTL eviction (ADR-004 Part 7).
 *
 * Claude Code hook events can fire twice (TaskCompleted + TeammateIdle).
 * This layer silently drops duplicate events within the TTL window.
 */
export class EventDedup {
  private readonly seen = new Map<string, number>(); // eventId → timestamp
  private readonly ttlMs: number;
  private duplicateCount = 0;

  constructor(ttlMs: number = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  isDuplicate(eventId: string): boolean {
    const now = Date.now();
    const prev = this.seen.get(eventId);

    if (prev !== undefined && now - prev < this.ttlMs) {
      this.duplicateCount++;
      return true;
    }

    this.seen.set(eventId, now);
    return false;
  }

  evictExpired(): void {
    const now = Date.now();
    for (const [id, ts] of this.seen) {
      if (now - ts >= this.ttlMs) {
        this.seen.delete(id);
      }
    }
  }

  size(): number {
    return this.seen.size;
  }

  getDuplicateCount(): number {
    return this.duplicateCount;
  }
}
