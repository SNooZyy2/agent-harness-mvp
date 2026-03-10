import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import { estimateTokens } from '../../src/budget/token-estimator.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawn } from 'node:child_process';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-route-hook-test-'));
}

const SCRIPTS_DIR = path.resolve(__dirname, '../../scripts/hooks');

/** Run a shell command with stdin input, returning stdout as a string. */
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

describe('route.sh hook script (UserPromptSubmit)', () => {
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
      taskDescription: 'refactor auth module',
    });

    const result = await runScript(
      `${SCRIPTS_DIR}/route.sh`,
      input,
      { HARNESS_PORT: String(port) },
    );

    expect(result.stdout).toContain('[HARNESS v1]');
    expect(result.stdout).toContain('[ROUTING]');
  });

  it('produces dense [TAG] key=value format (ADR-002)', async () => {
    const input = JSON.stringify({
      taskDescription: 'implement user authentication',
    });

    const result = await runScript(
      `${SCRIPTS_DIR}/route.sh`,
      input,
      { HARNESS_PORT: String(port) },
    );

    // Dense format: [TAG] key=value pairs
    const lines = result.stdout.trim().split('\n');
    expect(lines[0]).toBe('[HARNESS v1]');
    // [ROUTING] line has model=, confidence=, basis= keys
    const routingLine = lines.find(l => l.startsWith('[ROUTING]'));
    expect(routingLine).toBeDefined();
    expect(routingLine).toMatch(/model=\S+/);
    expect(routingLine).toMatch(/confidence=\d+\.\d+/);
    expect(routingLine).toMatch(/basis=\S+/);
  });

  it('output is ≤150 tokens (ADR-002 token budget)', async () => {
    const input = JSON.stringify({
      taskDescription: 'refactor the entire authentication module with new JWT handling',
    });

    const result = await runScript(
      `${SCRIPTS_DIR}/route.sh`,
      input,
      { HARNESS_PORT: String(port) },
    );

    const tokens = estimateTokens(result.stdout.trim());
    expect(tokens).toBeLessThanOrEqual(150);
  });

  it('exits 0 always — never blocks Claude (ADR-007 F20)', async () => {
    const input = JSON.stringify({
      taskDescription: 'some task',
    });

    const result = await runScript(
      `${SCRIPTS_DIR}/route.sh`,
      input,
      { HARNESS_PORT: String(port) },
    );

    expect(result.exitCode).toBe(0);
  });
});

describe('route.sh fail-open behavior', () => {
  it('exits 0 when sidecar is down (fail-open, ADR-002)', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/route.sh`,
      '{"taskDescription":"test task"}',
      { HARNESS_PORT: '19999' },
    );

    expect(result.exitCode).toBe(0);
  });

  it('produces no output when sidecar is unavailable', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/route.sh`,
      '{"taskDescription":"test task"}',
      { HARNESS_PORT: '19999' },
    );

    expect(result.stdout.trim()).toBe('');
  });

  it('handles malformed JSON input gracefully (exit 0)', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/route.sh`,
      'not valid json at all',
      { HARNESS_PORT: '19999' },
    );

    expect(result.exitCode).toBe(0);
  });
});

describe('route.sh shadow mode (ADR-002 Part 8)', () => {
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

  it('in shadow mode, queries sidecar but discards output', async () => {
    const input = JSON.stringify({
      taskDescription: 'refactor auth module',
    });

    // Fetch stats before the shadow request to get baseline route count
    const statsBefore = await fetch(`http://127.0.0.1:${port}/stats`);
    const beforeJson = await statsBefore.json() as Record<string, unknown>;
    const beforeRoutes = (beforeJson.routerStats as Record<string, number>)?.totalRoutes ?? 0;

    const result = await runScript(
      `${SCRIPTS_DIR}/route.sh`,
      input,
      { HARNESS_PORT: String(port), HARNESS_MODE: 'shadow' },
    );

    // Shadow mode produces no stdout output
    expect(result.stdout.trim()).toBe('');
    expect(result.exitCode).toBe(0);

    // Verify the sidecar actually received and processed the shadow request
    // by checking that totalRoutes increased (one per /route call)
    const statsAfter = await fetch(`http://127.0.0.1:${port}/stats`);
    const afterJson = await statsAfter.json() as Record<string, unknown>;
    const afterRoutes = (afterJson.routerStats as Record<string, number>)?.totalRoutes ?? 0;
    expect(afterRoutes).toBeGreaterThan(beforeRoutes);
  });
});

describe('route.sh hooks-config registration', () => {
  it('UserPromptSubmit event is registered in hooks config', async () => {
    const { generateHooksConfig } = await import('../../src/hooks/hooks-config.js');
    const config = generateHooksConfig('/path/to/harness');

    // UserPromptSubmit should have its own entry
    const hooksConfig = config.hooks as Record<string, unknown>;
    expect(hooksConfig.UserPromptSubmit).toBeDefined();
    const entries = hooksConfig.UserPromptSubmit as Array<{ command: string; timeout: number; matcher: string }>;
    expect(entries).toHaveLength(1);
    expect(entries[0].command).toContain('route.sh');
    expect(entries[0].timeout).toBe(2000);
  });
});
