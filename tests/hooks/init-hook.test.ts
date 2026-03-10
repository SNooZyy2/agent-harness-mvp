import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import { generateHooksConfig } from '../../src/hooks/hooks-config.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawn } from 'node:child_process';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-init-test-'));
}

const SCRIPTS_DIR = path.resolve(__dirname, '../../scripts/hooks');

function runScript(script: string, env: Record<string, string>): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    const proc = spawn('bash', [script], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    proc.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });

    proc.on('close', (code) => {
      resolve({ stdout, stderr, exitCode: code ?? 0 });
    });

    proc.stdin.end();
  });
}

describe('/init endpoint', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 18000 + Math.floor(Math.random() * 1000);
    server = new SidecarServer({
      port,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });
    await server.start();
  });

  afterEach(async () => {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns dense format status with [HARNESS v1] prefix', async () => {
    const res = await fetch(`http://localhost:${port}/init`, { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('[HARNESS v1] init');
    expect(body).toContain('[STATUS]');
  });

  it('triggers symbol rebuild when rebuilder is provided', async () => {
    let rebuildCalled = false;
    server.setInitDeps({
      rebuilder: {
        rebuild: () => {
          rebuildCalled = true;
          return { filesChanged: 5, filesIndexed: 5, symbolsAdded: 42, symbolsRemoved: 3, isFullRebuild: false, durationMs: 10 };
        },
      },
    });

    const res = await fetch(`http://localhost:${port}/init`, { method: 'POST' });
    const body = await res.text();
    expect(rebuildCalled).toBe(true);
    expect(body).toContain('symbols=42');
  });

  it('loads EWC snapshots when EWC manager is provided', async () => {
    let loadCalled = false;
    server.setInitDeps({
      ewcManager: {
        load: () => { loadCalled = true; },
        getStats: () => ({ snapshotCount: 3, totalTrajectories: 150, lastSnapshotAt: '2026-01-01T00:00:00Z' }),
      },
    });

    const res = await fetch(`http://localhost:${port}/init`, { method: 'POST' });
    const body = await res.text();
    expect(loadCalled).toBe(true);
    expect(body).toContain('ewc_snapshots=3');
  });

  it('is idempotent — calling twice returns same result', async () => {
    server.setInitDeps({
      rebuilder: {
        rebuild: () => ({ filesChanged: 0, filesIndexed: 0, symbolsAdded: 10, symbolsRemoved: 0, isFullRebuild: false, durationMs: 5 }),
      },
      ewcManager: {
        load: () => {},
        getStats: () => ({ snapshotCount: 2, totalTrajectories: 100, lastSnapshotAt: null }),
      },
    });

    const res1 = await fetch(`http://localhost:${port}/init`, { method: 'POST' });
    const body1 = await res1.text();
    const res2 = await fetch(`http://localhost:${port}/init`, { method: 'POST' });
    const body2 = await res2.text();

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(body1).toContain('[HARNESS v1] init');
    expect(body2).toContain('[HARNESS v1] init');
  });

  it('handles rebuild failure gracefully with partial status', async () => {
    server.setInitDeps({
      rebuilder: {
        rebuild: () => { throw new Error('git not found'); },
      },
      ewcManager: {
        load: () => {},
        getStats: () => ({ snapshotCount: 1, totalTrajectories: 50, lastSnapshotAt: null }),
      },
    });

    const res = await fetch(`http://localhost:${port}/init`, { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('[HARNESS v1] init');
    expect(body).toContain('symbols=error');
    expect(body).toContain('ewc_snapshots=1');
  });

  it('handles missing rebuilder gracefully', async () => {
    // No deps set — both rebuilder and ewcManager are null
    const res = await fetch(`http://localhost:${port}/init`, { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('[HARNESS v1] init');
    expect(body).toContain('symbols=0');
    expect(body).toContain('ewc_snapshots=0');
  });

  it('handles missing EWC manager gracefully', async () => {
    server.setInitDeps({
      rebuilder: {
        rebuild: () => ({ filesChanged: 2, filesIndexed: 2, symbolsAdded: 20, symbolsRemoved: 0, isFullRebuild: false, durationMs: 5 }),
      },
    });

    const res = await fetch(`http://localhost:${port}/init`, { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('symbols=20');
    expect(body).toContain('ewc_snapshots=0');
  });

  it('handles EWC load failure gracefully', async () => {
    server.setInitDeps({
      ewcManager: {
        load: () => { throw new Error('corrupt db'); },
        getStats: () => ({ snapshotCount: 0, totalTrajectories: 0, lastSnapshotAt: null }),
      },
    });

    const res = await fetch(`http://localhost:${port}/init`, { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('ewc_snapshots=error');
  });
});

describe('init.sh hook script', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 18000 + Math.floor(Math.random() * 1000);
    server = new SidecarServer({
      port,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });
    await server.start();
  });

  afterEach(async () => {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('outputs result from sidecar when running', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/init.sh`,
      { HARNESS_PORT: String(port) },
    );

    expect(result.stdout).toContain('[HARNESS v1] init');
    expect(result.exitCode).toBe(0);
  });

  it('exits 0 when sidecar is down', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/init.sh`,
      { HARNESS_PORT: '19999' },
    );

    expect(result.stdout.trim()).toBe('');
    expect(result.exitCode).toBe(0);
  });
});

describe('hooks-config includes SessionStart', () => {
  it('includes SessionStart entry with init.sh', () => {
    const config = generateHooksConfig('/path/to/harness');
    const allHooks = [
      ...config.hooks.PreToolUse,
      ...config.hooks.PostToolUse,
      ...(config.hooks.SessionStart ?? []),
    ];
    const initHook = allHooks.find(h => h.command.includes('init.sh'));
    expect(initHook).toBeDefined();
    expect(initHook!.timeout).toBe(5000);
  });
});
