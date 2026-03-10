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

  it('writes PID:PORT format when port is provided (M4)', () => {
    const result = acquirePidLock(pidFile, 7420);
    expect(result.acquired).toBe(true);
    const content = fs.readFileSync(pidFile, 'utf-8').trim();
    expect(content).toBe(`${process.pid}:7420`);
  });

  it('reads existing PID:PORT and returns port on conflict (M4)', () => {
    fs.writeFileSync(pidFile, `${process.pid}:8080`);
    const result = acquirePidLock(pidFile, 7420);
    expect(result.acquired).toBe(false);
    expect(result.existingPid).toBe(process.pid);
    expect(result.existingPort).toBe(8080);
  });

  it('cleans up stale PID:PORT file and acquires lock (M4)', () => {
    fs.writeFileSync(pidFile, '999999999:9999');
    const result = acquirePidLock(pidFile, 7420);
    expect(result.acquired).toBe(true);
    const content = fs.readFileSync(pidFile, 'utf-8').trim();
    expect(content).toBe(`${process.pid}:7420`);
  });

  it('release works with PID:PORT format (M4)', () => {
    acquirePidLock(pidFile, 7420);
    releasePidLock(pidFile);
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  it('backwards-compatible with PID-only format (M4)', () => {
    fs.writeFileSync(pidFile, '999999999');
    const result = acquirePidLock(pidFile);
    expect(result.acquired).toBe(true);
    expect(result.existingPort).toBeUndefined();
  });
});
