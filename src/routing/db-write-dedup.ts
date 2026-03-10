/**
 * DB Write Dedup — D13 Layer 3 (ADR-004 Part 8).
 *
 * Application-level dedup for learning signals.
 * Dedup key: (session_id, task_description hash, outcome).
 * Log tables (routing_divergences) append freely.
 * UPSERT for metadata table.
 */

import type { HarnessDb } from '../shared/types.js';

const DEDUP_TTL_MS = 300_000; // 5 minutes

interface DedupEntry {
  readonly key: string;
  readonly expiresAt: number;
}

export class DbWriteDedup {
  private readonly seen = new Map<string, DedupEntry>();
  private duplicateCount = 0;

  /**
   * Check if a trajectory write is a duplicate.
   * Returns true if this is a NEW write that should proceed.
   */
  isNewTrajectory(sessionId: number, taskDescription: string, outcome: string): boolean {
    this.evictExpired();
    const key = `${sessionId}:${hashString(taskDescription)}:${outcome}`;

    if (this.seen.has(key)) {
      this.duplicateCount++;
      return false;
    }

    this.seen.set(key, { key, expiresAt: Date.now() + DEDUP_TTL_MS });
    return true;
  }

  /** Write to metadata table with UPSERT semantics. */
  upsertMetadata(db: HarnessDb, key: string, value: string): void {
    db.db.prepare(
      'INSERT INTO metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(key, value);
  }

  getStats(): { duplicates: number; activeEntries: number } {
    return { duplicates: this.duplicateCount, activeEntries: this.seen.size };
  }

  private evictExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.seen) {
      if (now > entry.expiresAt) {
        this.seen.delete(key);
      }
    }
  }
}

/** Simple string hash for dedup keys. */
function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  return h;
}
