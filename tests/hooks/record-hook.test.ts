import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as http from 'node:http';
import { spawn } from 'node:child_process';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-record-test-'));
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

function request(port: number, method: string, urlPath: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          try { resolve({ status: res.statusCode!, body: JSON.parse(text) }); }
          catch { resolve({ status: res.statusCode!, body: text }); }
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

describe('POST /record endpoint', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 18500 + Math.floor(Math.random() * 1000);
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

  it('returns 200 with empty body on valid record request', async () => {
    const res = await request(port, 'POST', '/record', {
      tool_name: 'Read',
      file_path: '/src/main.ts',
      timestamp: '2026-03-10T12:00:00Z',
      session_id: 'session-abc',
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
  });

  it('records read access for Read tool', async () => {
    await request(port, 'POST', '/record', {
      tool_name: 'Read',
      file_path: '/src/main.ts',
      timestamp: '2026-03-10T12:00:00Z',
      session_id: 'session-abc',
    });

    const row = server.db!.db.prepare(
      'SELECT * FROM file_access_log WHERE session_id = ?'
    ).get('session-abc') as Record<string, unknown>;

    expect(row).toBeDefined();
    expect(row.tool_name).toBe('Read');
    expect(row.file_path).toBe('/src/main.ts');
    expect(row.access_type).toBe('read');
  });

  it('records read access for Grep tool', async () => {
    await request(port, 'POST', '/record', {
      tool_name: 'Grep',
      file_path: '/src/utils.ts',
      timestamp: '2026-03-10T12:00:00Z',
      session_id: 'session-def',
    });

    const row = server.db!.db.prepare(
      'SELECT * FROM file_access_log WHERE session_id = ?'
    ).get('session-def') as Record<string, unknown>;

    expect(row).toBeDefined();
    expect(row.access_type).toBe('read');
  });

  it('records read access for Glob tool', async () => {
    await request(port, 'POST', '/record', {
      tool_name: 'Glob',
      file_path: '/src/',
      timestamp: '2026-03-10T12:00:00Z',
      session_id: 'session-ghi',
    });

    const row = server.db!.db.prepare(
      'SELECT * FROM file_access_log WHERE session_id = ?'
    ).get('session-ghi') as Record<string, unknown>;

    expect(row).toBeDefined();
    expect(row.access_type).toBe('read');
  });

  it('records write access for Write tool', async () => {
    await request(port, 'POST', '/record', {
      tool_name: 'Write',
      file_path: '/src/new-file.ts',
      timestamp: '2026-03-10T12:00:00Z',
      session_id: 'session-jkl',
    });

    const row = server.db!.db.prepare(
      'SELECT * FROM file_access_log WHERE session_id = ?'
    ).get('session-jkl') as Record<string, unknown>;

    expect(row).toBeDefined();
    expect(row.access_type).toBe('write');
  });

  it('records write access for Edit tool', async () => {
    await request(port, 'POST', '/record', {
      tool_name: 'Edit',
      file_path: '/src/existing.ts',
      timestamp: '2026-03-10T12:00:00Z',
      session_id: 'session-mno',
    });

    const row = server.db!.db.prepare(
      'SELECT * FROM file_access_log WHERE session_id = ?'
    ).get('session-mno') as Record<string, unknown>;

    expect(row).toBeDefined();
    expect(row.access_type).toBe('write');
  });

  it('records multiple accesses in sequence', async () => {
    await request(port, 'POST', '/record', {
      tool_name: 'Read',
      file_path: '/src/a.ts',
      session_id: 'session-multi',
    });
    await request(port, 'POST', '/record', {
      tool_name: 'Edit',
      file_path: '/src/b.ts',
      session_id: 'session-multi',
    });
    await request(port, 'POST', '/record', {
      tool_name: 'Grep',
      file_path: '/src/c.ts',
      session_id: 'session-multi',
    });

    const rows = server.db!.db.prepare(
      'SELECT * FROM file_access_log WHERE session_id = ? ORDER BY id'
    ).all('session-multi') as Array<Record<string, unknown>>;

    expect(rows).toHaveLength(3);
    expect(rows[0].access_type).toBe('read');
    expect(rows[1].access_type).toBe('write');
    expect(rows[2].access_type).toBe('read');
  });

  it('returns 400 for missing required fields', async () => {
    const res = await request(port, 'POST', '/record', {
      tool_name: 'Read',
      // missing file_path and session_id
    });

    expect(res.status).toBe(400);
  });

  it('returns 400 for invalid JSON', async () => {
    const res = await new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/record', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 12 } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString();
            try { resolve({ status: res.statusCode!, body: JSON.parse(text) }); }
            catch { resolve({ status: res.statusCode!, body: text }); }
          });
        },
      );
      req.on('error', reject);
      req.write('not valid {}');
      req.end();
    });

    expect(res.status).toBe(400);
  });

  it('defaults access_type to read for unknown tool names', async () => {
    await request(port, 'POST', '/record', {
      tool_name: 'UnknownTool',
      file_path: '/src/foo.ts',
      session_id: 'session-unknown',
    });

    const row = server.db!.db.prepare(
      'SELECT * FROM file_access_log WHERE session_id = ?'
    ).get('session-unknown') as Record<string, unknown>;

    expect(row).toBeDefined();
    expect(row.access_type).toBe('read');
  });

  it('creates file_access_log table in harness.db', async () => {
    const tables = server.db!.db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='file_access_log'"
    ).all() as Array<{ name: string }>;

    expect(tables).toHaveLength(1);
    expect(tables[0].name).toBe('file_access_log');
  });
});

describe('record.sh hook script', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 18500 + Math.floor(Math.random() * 1000);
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

  it('produces no stdout output (completely silent, zero tokens)', async () => {
    const input = JSON.stringify({
      tool_name: 'Read',
      file_path: '/src/main.ts',
      timestamp: '2026-03-10T12:00:00Z',
      session_id: 'session-silent',
    });

    const result = await runScript(
      `${SCRIPTS_DIR}/record.sh`,
      input,
      { HARNESS_PORT: String(port) },
    );

    expect(result.stdout).toBe('');
  });

  it('records file access to DB when sidecar is running', async () => {
    const input = JSON.stringify({
      tool_name: 'Write',
      file_path: '/src/new.ts',
      timestamp: '2026-03-10T12:00:00Z',
      session_id: 'session-record',
    });

    await runScript(
      `${SCRIPTS_DIR}/record.sh`,
      input,
      { HARNESS_PORT: String(port) },
    );

    // Small delay to ensure the HTTP request completed
    await new Promise(r => setTimeout(r, 200));

    const row = server.db!.db.prepare(
      'SELECT * FROM file_access_log WHERE session_id = ?'
    ).get('session-record') as Record<string, unknown>;

    expect(row).toBeDefined();
    expect(row.tool_name).toBe('Write');
    expect(row.access_type).toBe('write');
  });

  it('exits 0 even when sidecar is down (fire-and-forget)', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/record.sh`,
      '{"tool_name":"Read","file_path":"/x","session_id":"s1"}',
      { HARNESS_PORT: '19999' },
    );

    expect(result.exitCode).toBe(0);
  });

  it('exits 0 and produces no output when sidecar is down', async () => {
    const result = await runScript(
      `${SCRIPTS_DIR}/record.sh`,
      '{"tool_name":"Read","file_path":"/x","session_id":"s1"}',
      { HARNESS_PORT: '19999' },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
  });
});
