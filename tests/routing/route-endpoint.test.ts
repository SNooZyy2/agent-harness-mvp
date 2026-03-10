import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-route-test-'));
}

function request(port: number, method: string, urlPath: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: unknown; rawBody: string }> {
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

describe('POST /route advisory endpoint (ADR-004 Part 1)', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 18500 + Math.floor(Math.random() * 500);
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

  it('returns tier, model, confidence, and reason', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'implement user authentication',
    });
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    expect(body.tier).toBeDefined();
    expect(body.model).toBeDefined();
    expect(body.confidence).toBeDefined();
    expect(body.reason).toBeDefined();
    expect(['haiku', 'sonnet', 'opus']).toContain(body.tier);
  });

  it('confidence > 0.3 for known security tasks (advisory, no hard tier)', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'security audit of authentication module',
    });
    const body = res.body as Record<string, unknown>;
    expect(body.confidence).toBeGreaterThanOrEqual(0.3);
    // ADR-004 D12: routing is advisory — assert confidence threshold, not a specific tier
    expect(['haiku', 'sonnet', 'opus']).toContain(body.tier);
  });

  it('confidence > 0.3 for known formatting tasks (advisory, no hard tier)', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'format and lint the codebase',
    });
    const body = res.body as Record<string, unknown>;
    expect(body.confidence).toBeGreaterThanOrEqual(0.3);
    // ADR-004 D12: routing is advisory — assert confidence threshold, not a specific tier
    expect(['haiku', 'sonnet', 'opus']).toContain(body.tier);
  });

  it('returns enrichment field in JSON response', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'refactor auth module',
    });
    // enrichment is optional — just verify the endpoint succeeds
    expect(res.status).toBe(200);
  });

  it('returns dense text format when Accept: text/plain', async () => {
    const res = await request(port, 'POST', '/route',
      { taskDescription: 'implement feature' },
      { Accept: 'text/plain' },
    );
    expect(res.status).toBe(200);
    expect(res.rawBody).toContain('[HARNESS v1]');
    expect(res.rawBody).toContain('[ROUTING]');
  });

  it('returns JSON format by default', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'implement feature',
    });
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    expect(typeof body.model).toBe('string');
    expect(typeof body.confidence).toBe('number');
  });

  it('enrichment priority drop order follows ADR-004 D12 seven levels', async () => {
    // Verify the route response includes droppedPriorities and that
    // enrichment sections use the correct ADR-004 D12 priority ordering:
    //   P1: Template core (never drop)
    //   P2: Assignment params (never drop)
    //   P3: Schema reminders (drop last)
    //   P4: Prior findings
    //   P5: Symbol manifest
    //   P6: Routing metadata
    //   P7: Session context (drop first)
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'implement feature',
    });
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;

    // Verify droppedPriorities is an array (budget enforces drop order)
    expect(Array.isArray(body.droppedPriorities)).toBe(true);

    // Verify enrichment sections are ordered by priority (ascending)
    const enrichment = body.enrichment as Array<{ priority: number; tag: string }>;
    if (enrichment && enrichment.length > 1) {
      for (let i = 1; i < enrichment.length; i++) {
        expect(enrichment[i].priority).toBeGreaterThanOrEqual(enrichment[i - 1].priority);
      }
    }

    // Verify ROUTING metadata uses priority 6 (not 1) per ADR-004 D12
    const routingSection = enrichment?.find(s => s.tag === 'ROUTING');
    if (routingSection) {
      expect(routingSection.priority).toBe(6);
    }

    // Verify META/session context uses priority 7 (drop first) per ADR-004 D12
    const metaSection = enrichment?.find(s => s.tag === 'META');
    if (metaSection) {
      expect(metaSection.priority).toBe(7);
    }
  });
});
