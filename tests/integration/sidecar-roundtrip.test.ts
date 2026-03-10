import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-integration-'));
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

describe('sidecar round-trip integration (cross-module wiring)', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 19000 + Math.floor(Math.random() * 500);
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

  it('POST /route → routing_decisions row after POST /learn with recommendedModel', async () => {
    // Step 1: Route a security task → expect opus
    const routeRes = await request(port, 'POST', '/route', {
      taskDescription: 'security audit of auth module',
    });
    expect(routeRes.status).toBe(200);
    const routeBody = routeRes.body as Record<string, unknown>;
    expect(routeBody.tier).toBe('opus');
    expect(routeBody.totalTokens).toBeDefined();

    // Step 2: Record the outcome with the recommended model from the route
    const learnRes = await request(port, 'POST', '/learn', {
      taskDescription: 'security audit of auth module',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
      sessionId: 1,
      recommendedModel: routeBody.model,
      routeConfidence: routeBody.confidence,
      routeBasis: routeBody.reason,
    });
    expect(learnRes.status).toBe(200);
    const learnBody = learnRes.body as Record<string, unknown>;
    expect(learnBody.divergence).toBe(true);

    // Step 3: Verify DB has a routing_decisions row with actual confidence
    const row = server.db!.db.prepare(
      'SELECT * FROM routing_decisions ORDER BY id DESC LIMIT 1'
    ).get() as Record<string, unknown>;
    expect(row).toBeDefined();
    expect(row.recommended_model).toBe('claude-opus-4-6');
    expect(row.actual_model).toBe('claude-sonnet-4-6');
    expect(row.diverged).toBe(1);
    expect(row.confidence).toBe(routeBody.confidence);
    expect(row.basis).toBe(routeBody.reason);
  });

  it('POST /route → no divergence row when model matches', async () => {
    const routeRes = await request(port, 'POST', '/route', {
      taskDescription: 'fix a simple typo',
    });
    const routeBody = routeRes.body as Record<string, unknown>;

    await request(port, 'POST', '/learn', {
      taskDescription: 'fix a simple typo',
      model: routeBody.model,
      outcome: 'success',
      sessionId: 1,
      recommendedModel: routeBody.model,
    });

    const divergenceRow = server.db!.db.prepare(
      'SELECT COUNT(*) as cnt FROM routing_divergences'
    ).get() as { cnt: number };
    expect(divergenceRow.cnt).toBe(0);
  });

  it('POST /learn records trajectory with actual outcome from payload', async () => {
    const learnRes = await request(port, 'POST', '/learn', {
      taskDescription: 'implement feature',
      model: 'claude-opus-4-6',
      outcome: 'failure',
      sessionId: 42,
    });
    expect(learnRes.status).toBe(200);

    const row = server.db!.db.prepare(
      'SELECT * FROM sona_trajectories ORDER BY trajectory_id DESC LIMIT 1'
    ).get() as Record<string, unknown>;
    expect(row.outcome).toBe('failure');
    expect(row.model).toBe('claude-opus-4-6');
    expect(row.session_id).toBe(42);
  });

  it('POST /route accepts Claude hook payload format (transparent relay)', async () => {
    const hookPayload = {
      tool_name: 'Task',
      tool_input: { description: 'security review of payment module', command: 'implement' },
    };
    const res = await request(port, 'POST', '/route', hookPayload);
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    expect(body.tier).toBe('opus');
    expect(body.model).toBeDefined();
  });

  it('POST /learn accepts Claude hook payload format (transparent relay)', async () => {
    const hookPayload = {
      tool_name: 'Task',
      tool_input: { description: 'format code files' },
      tool_result: { outcome: 'partial', model: 'claude-haiku-4-5-20251001' },
    };
    const res = await request(port, 'POST', '/learn', hookPayload);
    expect(res.status).toBe(200);

    const row = server.db!.db.prepare(
      'SELECT * FROM sona_trajectories ORDER BY trajectory_id DESC LIMIT 1'
    ).get() as Record<string, unknown>;
    expect(row.outcome).toBe('partial');
    expect(row.model).toBe('claude-haiku-4-5-20251001');
  });

  it('POST /route returns totalTokens and droppedPriorities from budget assembly', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'implement user auth',
    });
    const body = res.body as Record<string, unknown>;
    expect(typeof body.totalTokens).toBe('number');
    expect(Array.isArray(body.droppedPriorities)).toBe(true);
  });

  it('learned priors change subsequent /route response after 20+ divergences per-category', async () => {
    // Seed 20+ divergences for taskCategory "security" where Claude overrides to opus
    // (prior update triggers every 20 per-category divergences per ADR-004)
    // Each request uses unique sessionId to avoid event dedup
    // Include findings data so quality > 0 (needed for qualityDelta check)
    for (let i = 0; i < 21; i++) {
      await request(port, 'POST', '/learn', {
        taskDescription: `security task ${i}`,
        model: 'claude-opus-4-6',
        outcome: 'success',
        sessionId: 100 + i,
        recommendedModel: 'claude-sonnet-4-6',
        taskCategory: 'security',
        findingsCount: 3,
        linesAnalyzed: 100,
        totalLines: 200,
        hasHighSeverity: true,
      });
    }

    // Route with taskCategory "security" — should use prior override to opus
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'implement user feature',
      taskCategory: 'security',
    });
    const body = res.body as Record<string, unknown>;
    expect(body.model).toBe('claude-opus-4-6');
    expect(body.reason).toContain('prior-override');
  });

  it('trajectory count increases after multiple /learn calls', async () => {
    for (let i = 0; i < 3; i++) {
      await request(port, 'POST', '/learn', {
        taskDescription: `task ${i}`,
        model: 'claude-sonnet-4-6',
        outcome: 'success',
        sessionId: 1,
      });
    }
    expect(server.db!.getTrajectoryCount()).toBe(3);
  });
});
