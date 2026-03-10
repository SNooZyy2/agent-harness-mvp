import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { acquirePidLock, releasePidLock } from '../../src/resilience/pid-flock.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

describe('PID Flock (ADR-007 Part 5, J32)', () => {
  let tmpDir: string;
  let pidFile: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pid-flock-test-'));
    pidFile = path.join(tmpDir, 'test.pid');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('acquires lock when no PID file exists', () => {
    const result = acquirePidLock(pidFile);
    expect(result.acquired).toBe(true);
    expect(fs.existsSync(pidFile)).toBe(true);
    expect(fs.readFileSync(pidFile, 'utf-8').trim()).toBe(String(process.pid));
  });

  it('fails when another process holds the lock', () => {
    // Write our own PID (simulating another live process)
    fs.writeFileSync(pidFile, String(process.pid));
    const result = acquirePidLock(pidFile);
    expect(result.acquired).toBe(false);
    expect(result.existingPid).toBe(process.pid);
  });

  it('acquires lock when PID file has stale PID', () => {
    // Write a PID that definitely doesn't exist
    fs.writeFileSync(pidFile, '999999999');
    const result = acquirePidLock(pidFile);
    expect(result.acquired).toBe(true);
  });

  it('release removes PID file when it matches our PID', () => {
    acquirePidLock(pidFile);
    releasePidLock(pidFile);
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it('release does not remove PID file if PID differs', () => {
    fs.writeFileSync(pidFile, '12345');
    releasePidLock(pidFile);
    expect(fs.existsSync(pidFile)).toBe(true);
  });

  it('creates parent directory if needed', () => {
    const deepPath = path.join(tmpDir, 'sub', 'dir', 'test.pid');
    const result = acquirePidLock(deepPath);
    expect(result.acquired).toBe(true);
    expect(fs.existsSync(deepPath)).toBe(true);
  });
});
