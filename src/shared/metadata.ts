/**
 * Metadata table helpers (ADR-006 Part 1).
 *
 * Generic key-value bookkeeping for sidecar state that needs
 * to survive restarts (e.g., incremental rebuild cursors).
 */

import type { HarnessDb } from './types.js';

/**
 * Retrieve a metadata value by key.
 * Returns null if the key does not exist.
 */
export function getMetadata(harness: HarnessDb, key: string): string | null {
  const row = harness.db
    .prepare('SELECT value FROM metadata WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

/**
 * Set a metadata value with upsert semantics.
 * Inserts if the key does not exist, updates if it does.
 */
export function setMetadata(harness: HarnessDb, key: string, value: string): void {
  harness.db
    .prepare(
      'INSERT INTO metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    .run(key, value);
}
