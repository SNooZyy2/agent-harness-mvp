import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawn } from 'node:child_process';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-shutdown-test-'));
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

describe('shutdown.sh hook script', () => {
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
    try { await server.stop(); } catch { /* already stopped by shutdown */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('sends POST /shutdown and receives dense format response', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/shutdown.sh`,
      { HARNESS_PORT: String(port) },
    );

    expect(result.stdout).toContain('[HARNESS v1] shutdown accepted');
    expect(result.exitCode).toBe(0);
  });

  it('exits 0 when sidecar is down (fail-open)', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/shutdown.sh`,
      { HARNESS_PORT: '19999' },
    );

    expect(result.stdout.trim()).toBe('');
    expect(result.exitCode).toBe(0);
  });
});
