import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openHarnessDb } from '../../src/shared/db.js';
import { getMetadata, setMetadata } from '../../src/shared/metadata.js';
import type { HarnessDb } from '../../src/shared/types.js';

describe('metadata CRUD (ADR-006 Part 1)', () => {
  let harness: HarnessDb;

  beforeEach(() => {
    harness = openHarnessDb(':memory:');
  });

  afterEach(() => {
    harness.close();
  });

  it('returns null for a non-existent key', () => {
    const result = getMetadata(harness, 'no-such-key');
    expect(result).toBeNull();
  });

  it('sets and retrieves a value', () => {
    setMetadata(harness, 'build-version', '1.0.0');
    const value = getMetadata(harness, 'build-version');
    expect(value).toBe('1.0.0');
  });

  it('overwrites existing key with upsert semantics', () => {
    setMetadata(harness, 'counter', '1');
    setMetadata(harness, 'counter', '2');
    expect(getMetadata(harness, 'counter')).toBe('2');
  });

  it('stores multiple independent keys', () => {
    setMetadata(harness, 'key-a', 'alpha');
    setMetadata(harness, 'key-b', 'beta');
    expect(getMetadata(harness, 'key-a')).toBe('alpha');
    expect(getMetadata(harness, 'key-b')).toBe('beta');
  });

  it('handles empty string values', () => {
    setMetadata(harness, 'empty', '');
    // The metadata table has value TEXT NOT NULL, but empty string is valid
    expect(getMetadata(harness, 'empty')).toBe('');
  });

  it('handles JSON-serialized values', () => {
    const data = JSON.stringify({ lastRebuild: 12345, fileCount: 42 });
    setMetadata(harness, 'index-state', data);
    const retrieved = getMetadata(harness, 'index-state');
    expect(JSON.parse(retrieved!)).toEqual({ lastRebuild: 12345, fileCount: 42 });
  });
});

describe('metadata persistence (integration)', () => {
  it('persists across separate reads within same connection', () => {
    const harness = openHarnessDb(':memory:');
    try {
      setMetadata(harness, 'persist-test', 'hello');
      // Simulate a separate read path
      const row = harness.db.prepare('SELECT value FROM metadata WHERE key = ?').get('persist-test') as { value: string } | undefined;
      expect(row?.value).toBe('hello');
    } finally {
      harness.close();
    }
  });
});
