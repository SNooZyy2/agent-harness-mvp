/**
 * Hook Event Dedup — D13 Layer 2 (ADR-004 Part 7).
 *
 * Deduplicates hook events using a Set<eventId> with 60-second TTL.
 * Prevents the double-fire problem (TaskCompleted + TeammateIdle)
 * from creating duplicate learning signals.
 */

const DEFAULT_TTL_MS = 60_000;

interface TrackedEvent {
  readonly eventId: string;
  readonly expiresAt: number;
}

export class EventDedup {
  private readonly seen = new Map<string, TrackedEvent>();
  private duplicateCount = 0;
  private totalCount = 0;
  private readonly ttlMs: number;

  constructor(ttlMs = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  /**
   * Check if an event is a duplicate. Returns true if this is a NEW event.
   * Throws on empty eventId.
   */
  isNew(eventId: string): boolean {
    if (!eventId) throw new Error('eventId must not be empty');

    this.evictExpired();
    this.totalCount++;

    if (this.seen.has(eventId)) {
      this.duplicateCount++;
      return false;
    }

    this.seen.set(eventId, {
      eventId,
      expiresAt: Date.now() + this.ttlMs,
    });
    return true;
  }

  getStats(): { total: number; duplicates: number; activeEntries: number } {
    this.evictExpired();
    return {
      total: this.totalCount,
      duplicates: this.duplicateCount,
      activeEntries: this.seen.size,
    };
  }

  private evictExpired(): void {
    const now = Date.now();
    for (const [id, entry] of this.seen) {
      if (now > entry.expiresAt) {
        this.seen.delete(id);
      }
    }
  }
}
