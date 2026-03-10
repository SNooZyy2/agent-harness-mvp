import { describe, it, expect } from 'vitest';
import { loadConfig, sanitizePath } from '../../src/shared/config.js';

describe('sanitizePath (ADR-001 path security)', () => {
  it('resolves relative paths to absolute', () => {
    const result = sanitizePath('harness.db');
    expect(result).toMatch(/^\/.*harness\.db$/);
  });

  it('returns empty string for empty input', () => {
    expect(sanitizePath('')).toBe('');
  });

  it('rejects paths with null bytes', () => {
    expect(() => sanitizePath('harness\0.db')).toThrow('null byte');
  });

  it('rejects relative paths that traverse upward', () => {
    expect(() => sanitizePath('../../etc/passwd')).toThrow('traversal');
  });

  it('allows absolute paths', () => {
    const result = sanitizePath('/tmp/test.db');
    expect(result).toBe('/tmp/test.db');
  });

  it('allows paths within current directory', () => {
    const result = sanitizePath('data/harness.db');
    expect(result).toContain('data/harness.db');
  });
});

describe('loadConfig', () => {
  it('returns default values when no overrides or env vars', () => {
    const config = loadConfig();
    expect(config.port).toBe(7420);
    expect(config.host).toBe('127.0.0.1');
  });

  it('applies overrides', () => {
    const config = loadConfig({ port: 9000, host: '0.0.0.0' });
    expect(config.port).toBe(9000);
    expect(config.host).toBe('0.0.0.0');
  });

  it('sanitizes dbPath', () => {
    const config = loadConfig({ dbPath: 'test.db' });
    expect(config.dbPath).toMatch(/^\/.*test\.db$/);
  });

  it('rejects traversal in dbPath', () => {
    expect(() => loadConfig({ dbPath: '../../etc/evil.db' })).toThrow('traversal');
  });
});
