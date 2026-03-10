import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-int-'));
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

describe('/manifest endpoint integration', () => {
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

  it('returns formatted text manifest for a file with symbols', async () => {
    // Insert symbols directly into DB
    server.db!.db.prepare(
      'INSERT INTO symbols (file_path, name, qualified_name, kind, line_start, line_end, signature, parent_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('src/app.ts', 'AppServer', 'AppServer', 'class', 1, 50, null, null);
    server.db!.db.prepare(
      'INSERT INTO symbols (file_path, name, qualified_name, kind, line_start, line_end, signature, parent_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('src/app.ts', 'start', 'AppServer.start', 'method', 10, 30, '(): Promise<void>', 'AppServer');

    const res = await request(port, 'GET', '/manifest?file=src/app.ts');
    expect(res.status).toBe(200);
    expect(res.rawBody).toContain('[SYM] src/app.ts');
    expect(res.rawBody).toContain('class AppServer');
    expect(res.rawBody).toContain('fn start');
  });

  it('returns empty 200 for unknown file', async () => {
    const res = await request(port, 'GET', '/manifest?file=src/nonexistent.ts');
    expect(res.status).toBe(200);
    expect(res.rawBody).toBe('');
  });

  it('returns 400 when file param is missing', async () => {
    const res = await request(port, 'GET', '/manifest');
    expect(res.status).toBe(400);
  });

  it('includes manifest enrichment in /route when targetFile has symbols', async () => {
    // Insert symbols
    server.db!.db.prepare(
      'INSERT INTO symbols (file_path, name, qualified_name, kind, line_start, line_end, signature, parent_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('src/target.ts', 'Handler', 'Handler', 'class', 1, 40, null, null);

    const res = await request(port, 'POST', '/route', {
      taskDescription: 'fix the handler bug',
      targetFile: 'src/target.ts',
    });
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    const enrichment = body.enrichment as Array<{ tag: string; content: string; priority: number }>;
    const symSlot = enrichment?.find(e => e.tag === 'SYM');
    expect(symSlot).toBeDefined();
    expect(symSlot!.content).toContain('[SYM] src/target.ts');
    expect(symSlot!.content).toContain('class Handler');
    expect(symSlot!.priority).toBe(5);
  });

  it('does not include manifest enrichment when targetFile has no symbols', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'refactor code',
      targetFile: 'src/empty.ts',
    });
    expect(res.status).toBe(200);
    const body = res.body as Record<string, unknown>;
    const enrichment = body.enrichment as Array<{ tag: string }>;
    const symSlot = enrichment?.find(e => e.tag === 'SYM');
    expect(symSlot).toBeUndefined();
  });
});
