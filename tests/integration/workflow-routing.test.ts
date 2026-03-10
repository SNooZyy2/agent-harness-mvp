import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-workflow-'));
}

function request(
  port: number,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = data
      ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) }
      : {};
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          try { resolve({ status: res.statusCode!, body: JSON.parse(text) as Record<string, unknown> }); }
          catch { resolve({ status: res.statusCode!, body: { raw: text } }); }
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

describe('workflow separation in routing pipeline (ADR-007 Part 4 integration)', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 19500 + Math.floor(Math.random() * 500);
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

  it('routes research and coding tasks through /route with different workflow contexts', async () => {
    // Research task
    const researchRes = await request(port, 'POST', '/route', {
      taskDescription: 'analyze the authentication flow for vulnerabilities',
    });
    expect(researchRes.status).toBe(200);

    // Coding task
    const codingRes = await request(port, 'POST', '/route', {
      taskDescription: 'implement JWT auth middleware for the API',
    });
    expect(codingRes.status).toBe(200);

    // Both should route successfully — the key test is that different
    // workflow types flow through the system without errors
    expect(researchRes.body.tier).toBeDefined();
    expect(codingRes.body.tier).toBeDefined();
  });

  it('records learn events with workflow-aware accuracy tracking', async () => {
    // Learn a research task
    const learnRes1 = await request(port, 'POST', '/learn', {
      sessionId: 1,
      taskDescription: 'analyze code patterns in auth module',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
    });
    expect(learnRes1.status).toBe(200);
    expect(learnRes1.body.trajectoryId).toBeDefined();

    // Learn a coding task
    const learnRes2 = await request(port, 'POST', '/learn', {
      sessionId: 1,
      taskDescription: 'implement new feature for user management',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
    });
    expect(learnRes2.status).toBe(200);
    expect(learnRes2.body.trajectoryId).toBeDefined();

    // Stats should show the accuracy breaker is tracking workflows
    const statsRes = await request(port, 'GET', '/stats');
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.accuracyBreaker).toBeDefined();
  });

  it('bad coding routes trip coding breaker without affecting research routing (K34)', async () => {
    // Send many successful research learns (with workflow prefix as route would add)
    for (let i = 0; i < 25; i++) {
      await request(port, 'POST', '/learn', {
        sessionId: 1,
        taskDescription: `[research] analyze security pattern ${i}`,
        model: 'claude-sonnet-4-6',
        outcome: 'success',
      });
    }

    // Send many failed coding learns to trip the coding workflow breaker
    for (let i = 0; i < 25; i++) {
      await request(port, 'POST', '/learn', {
        sessionId: 1,
        taskDescription: `[coding] implement feature ${i}`,
        model: 'claude-sonnet-4-6',
        outcome: 'failure',
      });
    }

    // Check stats — coding should be tripped, research should not
    const statsRes = await request(port, 'GET', '/stats');
    expect(statsRes.status).toBe(200);
    const ab = statsRes.body.accuracyBreaker as {
      tripped: boolean;
      trippedWorkflows: string[];
    };
    expect(ab.trippedWorkflows).toContain('coding');
    expect(ab.trippedWorkflows).not.toContain('research');

    // Research routing should still work normally
    const researchRoute = await request(port, 'POST', '/route', {
      taskDescription: 'analyze the database schema for optimization',
    });
    expect(researchRoute.status).toBe(200);
    expect(researchRoute.body.tier).toBeDefined();
  });
});
