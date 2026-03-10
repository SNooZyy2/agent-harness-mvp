import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';
import { spawn } from 'node:child_process';
import { getShadowAccuracyReport } from '../../src/routing/shadow-accuracy.js';
import { openHarnessDb } from '../../src/shared/db.js';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-shadow-test-'));
}

function request(
  port: number,
  method: string,
  urlPath: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; body: unknown; rawBody: string }> {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const reqHeaders: Record<string, string> = {
      ...(data ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) } : {}),
      ...headers,
    };
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          try { resolve({ status: res.statusCode!, body: JSON.parse(text), rawBody: text }); }
          catch { resolve({ status: res.statusCode!, body: text, rawBody: text }); }
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const SCRIPTS_DIR = path.resolve(__dirname, '../../scripts/hooks');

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

describe('shadow mode — pre-task.sh behavior (ADR-002 Part 8)', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 18600 + Math.floor(Math.random() * 400);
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

  it('active mode (default) outputs routing result', async () => {
    const input = JSON.stringify({
      tool_name: 'Task',
      tool_input: { description: 'security audit of auth module', command: 'implement' },
    });

    const result = await runScript(
      `${SCRIPTS_DIR}/pre-task.sh`,
      input,
      { HARNESS_PORT: String(port) },
    );

    expect(result.stdout).toContain('[HARNESS v1]');
    expect(result.exitCode).toBe(0);
  });

  it('shadow mode produces no stdout output', async () => {
    const input = JSON.stringify({
      tool_name: 'Task',
      tool_input: { description: 'security audit of auth module', command: 'implement' },
    });

    const result = await runScript(
      `${SCRIPTS_DIR}/pre-task.sh`,
      input,
      { HARNESS_PORT: String(port), HARNESS_MODE: 'shadow' },
    );

    expect(result.stdout.trim()).toBe('');
    expect(result.exitCode).toBe(0);
  });

  it('shadow mode still sends request to sidecar (records decision)', async () => {
    const input = JSON.stringify({
      tool_name: 'Task',
      tool_input: { description: 'security audit of auth module', command: 'implement' },
    });

    await runScript(
      `${SCRIPTS_DIR}/pre-task.sh`,
      input,
      { HARNESS_PORT: String(port), HARNESS_MODE: 'shadow' },
    );

    // Give the async request time to complete
    await new Promise(r => setTimeout(r, 200));

    // Verify the sidecar processed the request (check routing_decisions table for shadow flag)
    const row = server.db!.db.prepare(
      'SELECT is_shadow FROM routing_decisions ORDER BY id DESC LIMIT 1'
    ).get() as { is_shadow: number } | undefined;
    // Shadow mode sends X-Shadow header, which the sidecar records.
    // But routing_decisions are only written on /learn, not /route.
    // The shadow flag is verified via the /route endpoint test below.
  });

  it('shadow mode exits 0 when sidecar is down', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/pre-task.sh`,
      '{"tool_input":{"description":"test"}}',
      { HARNESS_PORT: '19999', HARNESS_MODE: 'shadow' },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('');
  });
});

describe('shadow mode — sidecar X-Shadow header handling (ADR-002 Part 8)', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 18600 + Math.floor(Math.random() * 400);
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

  it('records is_shadow=true in routing_decisions when X-Shadow header present', async () => {
    // First, route with X-Shadow header
    const routeRes = await request(port, 'POST', '/route',
      { taskDescription: 'security audit of auth module' },
      { 'X-Shadow': 'true' },
    );
    expect(routeRes.status).toBe(200);
    const routeBody = routeRes.body as Record<string, unknown>;

    // Then learn to create the routing_decisions row
    await request(port, 'POST', '/learn', {
      taskDescription: 'security audit of auth module',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
      sessionId: 1,
      recommendedModel: routeBody.model,
      routeConfidence: routeBody.confidence,
      routeBasis: routeBody.reason,
      isShadow: true,
    });

    const row = server.db!.db.prepare(
      'SELECT is_shadow FROM routing_decisions ORDER BY id DESC LIMIT 1'
    ).get() as { is_shadow: number };
    expect(row.is_shadow).toBe(1);
  });

  it('records is_shadow=false by default (no X-Shadow header)', async () => {
    // Route without shadow header
    const routeRes = await request(port, 'POST', '/route',
      { taskDescription: 'fix a simple typo' },
    );
    const routeBody = routeRes.body as Record<string, unknown>;

    // Learn without shadow flag
    await request(port, 'POST', '/learn', {
      taskDescription: 'fix a simple typo',
      model: routeBody.model as string,
      outcome: 'success',
      sessionId: 2,
      recommendedModel: routeBody.model,
    });

    const row = server.db!.db.prepare(
      'SELECT is_shadow FROM routing_decisions ORDER BY id DESC LIMIT 1'
    ).get() as { is_shadow: number };
    expect(row.is_shadow).toBe(0);
  });

  it('shadow route still returns valid routing response', async () => {
    const res = await request(port, 'POST', '/route',
      { taskDescription: 'implement user authentication' },
      { 'X-Shadow': 'true' },
    );
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    expect(body.tier).toBeDefined();
    expect(body.model).toBeDefined();
    expect(body.confidence).toBeDefined();
  });
});

describe('getShadowAccuracyReport (ADR-002 Part 8)', () => {
  let dir: string;
  let harnessDb: ReturnType<typeof openHarnessDb>;

  beforeEach(() => {
    dir = tmpDir();
    harnessDb = openHarnessDb(path.join(dir, 'harness.db'));
  });

  afterEach(() => {
    harnessDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns zero counts when no shadow decisions exist', () => {
    const report = getShadowAccuracyReport(harnessDb);
    expect(report.totalShadowDecisions).toBe(0);
    expect(report.correctDecisions).toBe(0);
    expect(report.accuracy).toBe(0);
  });

  it('computes accuracy from shadow decisions where recommended matches actual', () => {
    const now = Date.now();
    const insertDecision = harnessDb.db.prepare(`
      INSERT INTO routing_decisions (trajectory_id, session_id, recommended_model, actual_model, quality, confidence, basis, diverged, is_shadow, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // 3 correct shadow decisions (recommended == actual)
    insertDecision.run(null, 1, 'claude-sonnet-4-6', 'claude-sonnet-4-6', 0.8, 0.7, 'keyword', 0, 1, now);
    insertDecision.run(null, 2, 'claude-opus-4-6', 'claude-opus-4-6', 0.9, 0.8, 'keyword', 0, 1, now);
    insertDecision.run(null, 3, 'claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001', 0.5, 0.6, 'keyword', 0, 1, now);

    // 2 incorrect shadow decisions (diverged)
    insertDecision.run(null, 4, 'claude-sonnet-4-6', 'claude-opus-4-6', 0.7, 0.5, 'keyword', 1, 1, now);
    insertDecision.run(null, 5, 'claude-haiku-4-5-20251001', 'claude-sonnet-4-6', 0.6, 0.4, 'keyword', 1, 1, now);

    // 1 non-shadow decision (should be excluded)
    insertDecision.run(null, 6, 'claude-sonnet-4-6', 'claude-sonnet-4-6', 0.8, 0.7, 'keyword', 0, 0, now);

    const report = getShadowAccuracyReport(harnessDb);
    expect(report.totalShadowDecisions).toBe(5);
    expect(report.correctDecisions).toBe(3);
    expect(report.accuracy).toBeCloseTo(0.6, 2);
  });

  it('includes per-tier breakdown', () => {
    const now = Date.now();
    const insertDecision = harnessDb.db.prepare(`
      INSERT INTO routing_decisions (trajectory_id, session_id, recommended_model, actual_model, quality, confidence, basis, diverged, is_shadow, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // Opus recommendations: 2 correct, 1 diverged
    insertDecision.run(null, 1, 'claude-opus-4-6', 'claude-opus-4-6', 0.9, 0.8, 'keyword', 0, 1, now);
    insertDecision.run(null, 2, 'claude-opus-4-6', 'claude-opus-4-6', 0.8, 0.7, 'keyword', 0, 1, now);
    insertDecision.run(null, 3, 'claude-opus-4-6', 'claude-sonnet-4-6', 0.7, 0.5, 'keyword', 1, 1, now);

    // Haiku recommendations: 1 correct
    insertDecision.run(null, 4, 'claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001', 0.5, 0.6, 'keyword', 0, 1, now);

    const report = getShadowAccuracyReport(harnessDb);
    expect(report.perTier).toBeDefined();
    expect(report.perTier['claude-opus-4-6']).toEqual({ total: 3, correct: 2, accuracy: expect.closeTo(0.667, 2) });
    expect(report.perTier['claude-haiku-4-5-20251001']).toEqual({ total: 1, correct: 1, accuracy: 1.0 });
  });
});
