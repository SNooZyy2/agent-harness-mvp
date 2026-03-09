import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { PidFileManager } from '../../src/resilience/pid-flock.js';

describe('PidFileManager', () => {
  const tmpDir = os.tmpdir();

  function makePidPath(): string {
    return path.join(tmpDir, `test-sidecar-${Date.now()}-${Math.random().toString(36).slice(2)}.pid`);
  }

  it('acquires PID file when no existing sidecar', () => {
    const pidPath = makePidPath();
    const manager = new PidFileManager(pidPath);
    const result = manager.acquire(7842);
    expect(result.acquired).toBe(true);
    expect(fs.existsSync(pidPath)).toBe(true);
    manager.release();
  });

  it('PID file contains port and PID', () => {
    const pidPath = makePidPath();
    const manager = new PidFileManager(pidPath);
    manager.acquire(7842);
    const content = fs.readFileSync(pidPath, 'utf-8');
    expect(content).toContain(String(process.pid));
    expect(content).toContain('7842');
    manager.release();
  });

  it('detects stale PID file (non-existent process)', () => {
    const pidPath = makePidPath();
    // Write a stale PID file with a definitely-dead PID
    fs.writeFileSync(pidPath, JSON.stringify({ pid: 999999, port: 7842 }));
    const manager = new PidFileManager(pidPath);
    const result = manager.acquire(7842);
    expect(result.acquired).toBe(true);
    manager.release();
  });

  it('release removes PID file', () => {
    const pidPath = makePidPath();
    const manager = new PidFileManager(pidPath);
    manager.acquire(7842);
    manager.release();
    expect(fs.existsSync(pidPath)).toBe(false);
  });

  it('second manager cannot acquire when first holds the PID file', () => {
    const pidPath = makePidPath();
    const m1 = new PidFileManager(pidPath);
    const m2 = new PidFileManager(pidPath);

    const r1 = m1.acquire(7842);
    expect(r1.acquired).toBe(true);

    // Second manager sees the live process and cannot acquire
    const r2 = m2.acquire(9999);
    expect(r2.acquired).toBe(false);
    expect(r2.existingPort).toBe(7842);

    m1.release();
  });

  it('getExistingPort returns port from PID file', () => {
    const pidPath = makePidPath();
    fs.writeFileSync(pidPath, JSON.stringify({ pid: process.pid, port: 9999 }));
    const manager = new PidFileManager(pidPath);
    expect(manager.getExistingPort()).toBe(9999);
    fs.unlinkSync(pidPath);
  });
});
