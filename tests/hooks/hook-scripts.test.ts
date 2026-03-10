import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawn } from 'node:child_process';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-hook-test-'));
}

const SCRIPTS_DIR = path.resolve(__dirname, '../../scripts/hooks');

/** Run a shell command with stdin input, returning stdout as a string. Non-blocking. */
function runScript(script: string, stdinData: string, env: Record<string, string>): Promise<{ stdout: string; stderr: string; exitCode: number }> {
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

    proc.stdin.write(stdinData);
    proc.stdin.end();
  });
}

describe('pre-task.sh hook script', () => {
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

  it('produces [HARNESS v1] output when sidecar is running', async () => {
    const input = JSON.stringify({
      tool_name: 'Task',
      tool_input: { description: 'refactor auth module', command: 'implement' },
    });

    const result = await runScript(
      `${SCRIPTS_DIR}/pre-task.sh`,
      input,
      { HARNESS_PORT: String(port) },
    );

    expect(result.stdout).toContain('[HARNESS v1]');
    expect(result.stdout).toContain('[ROUTING]');
  });

  it('produces no output when sidecar is down (fail-open, ADR-002)', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/pre-task.sh`,
      '{"tool_input":{"description":"test task"}}',
      { HARNESS_PORT: '19999' },
    );

    expect(result.stdout.trim()).toBe('');
  });

  it('exits 0 even when sidecar is down (never block Claude)', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/pre-task.sh`,
      '{"tool_input":{"description":"test"}}',
      { HARNESS_PORT: '19999' },
    );

    expect(result.exitCode).toBe(0);
  });
});

describe('post-task.sh hook script', () => {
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

  it('records trajectory when sidecar is running', async () => {
    const input = JSON.stringify({
      tool_name: 'Task',
      tool_input: { description: 'analyze auth module' },
      tool_result: { outcome: 'success', model: 'claude-sonnet-4-6' },
    });

    await runScript(
      `${SCRIPTS_DIR}/post-task.sh`,
      input,
      { HARNESS_PORT: String(port) },
    );

    // Small delay to ensure the HTTP request completed
    await new Promise(r => setTimeout(r, 100));

    const count = server.db!.getTrajectoryCount();
    expect(count).toBe(1);
  });

  it('exits 0 when sidecar is down (fire-and-forget)', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/post-task.sh`,
      '{"tool_input":{"description":"test"}}',
      { HARNESS_PORT: '19999' },
    );

    expect(result.exitCode).toBe(0);
  });
});
