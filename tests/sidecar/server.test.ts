import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SidecarServer } from '../../src/sidecar/server.js';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import * as os from 'node:os';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'harness-test-'));
}

function request(port: number, method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      { hostname: '127.0.0.1', port, path, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} },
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

describe('SidecarServer', () => {
  let server: SidecarServer;
  let dir: string;

  beforeEach(() => {
    dir = tmpDir();
  });

  afterEach(async () => {
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('starts and creates harness.db with all Phase 1 tables', async () => {
    server = new SidecarServer({
      port: 0, // will pick random port in test
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });

    // Use a specific port for testing
    const testPort = 17428 + Math.floor(Math.random() * 1000);
    server = new SidecarServer({
      port: testPort,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });
    await server.start();

    expect(server.state).toBe('running');
    expect(fs.existsSync(path.join(dir, 'harness.db'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'harness.pid'))).toBe(true);

    // Verify all 8 Phase 1 tables exist
    const tables = server.db!.db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    ).all() as Array<{ name: string }>;
    const tableNames = tables.map(t => t.name);

    expect(tableNames).toContain('sona_trajectories');
    expect(tableNames).toContain('sona_patterns');
    expect(tableNames).toContain('routing_decisions');
    expect(tableNames).toContain('ewc_state');
    expect(tableNames).toContain('routing_divergences');
    expect(tableNames).toContain('hnsw_snapshot');
    expect(tableNames).toContain('harness_metrics');
    expect(tableNames).toContain('metadata');
  });

  it('writes and reads PID file', async () => {
    const testPort = 17428 + Math.floor(Math.random() * 1000);
    server = new SidecarServer({
      port: testPort,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });
    await server.start();

    const pidFileContent = fs.readFileSync(path.join(dir, 'harness.pid'), 'utf-8').trim();
    // ADR-007 Part 5: PID:PORT format
    const [pidStr, portStr] = pidFileContent.split(':');
    expect(parseInt(pidStr, 10)).toBe(process.pid);
    expect(parseInt(portStr, 10)).toBe(testPort);
  });

  it('removes PID file on stop', async () => {
    const testPort = 17428 + Math.floor(Math.random() * 1000);
    server = new SidecarServer({
      port: testPort,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });
    await server.start();
    await server.stop();

    expect(fs.existsSync(path.join(dir, 'harness.pid'))).toBe(false);
  });

  it('refuses to start when another instance is running (same PID file)', async () => {
    const testPort = 17428 + Math.floor(Math.random() * 1000);
    const pidFile = path.join(dir, 'harness.pid');

    // Write our own PID to simulate running instance
    fs.writeFileSync(pidFile, String(process.pid));

    server = new SidecarServer({
      port: testPort,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: pidFile,
    });

    await expect(server.start()).rejects.toThrow(/already running/);
  });

  it('cleans up stale PID file from dead process', async () => {
    const testPort = 17428 + Math.floor(Math.random() * 1000);
    const pidFile = path.join(dir, 'harness.pid');

    // Write a PID that definitely doesn't exist
    fs.writeFileSync(pidFile, '999999999');

    server = new SidecarServer({
      port: testPort,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: pidFile,
    });

    await server.start();
    expect(server.state).toBe('running');
  });
});

describe('SidecarServer HTTP endpoints', () => {
  let server: SidecarServer;
  let dir: string;
  let port: number;

  beforeEach(async () => {
    dir = tmpDir();
    port = 17428 + Math.floor(Math.random() * 1000);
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

  // --- /health ---

  it('GET /health returns status with degradation level', async () => {
    const res = await request(port, 'GET', '/health');
    expect(res.status).toBe(200);

    const body = res.body as Record<string, unknown>;
    expect(body.state).toBe('running');
    expect(typeof body.level).toBe('number');
    expect(typeof body.uptime).toBe('number');
    expect(typeof body.memoryMb).toBe('number');
    expect(Array.isArray(body.nativeModules)).toBe(true);
    expect(Array.isArray(body.missingModules)).toBe(true);
  });

  // --- /stats ---

  it('GET /stats returns trajectory and pattern counts', async () => {
    const res = await request(port, 'GET', '/stats');
    expect(res.status).toBe(200);

    const body = res.body as Record<string, unknown>;
    expect(body.trajectoryCount).toBe(0);
    expect(body.patternCount).toBe(0);
    expect(body.routerStats).toBeDefined();
  });

  // --- /route ---

  it('POST /route returns model recommendation from fallback router', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'implement new feature with tests',
    });
    expect(res.status).toBe(200);

    const body = res.body as Record<string, unknown>;
    expect(body.model).toBeDefined();
    expect(body.confidence).toBeDefined();
    expect(body.reason).toBeDefined();
    expect(body.tier).toBeDefined();
    expect(['haiku', 'sonnet', 'opus']).toContain(body.tier);
  });

  it('POST /route routes complex tasks to opus', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'design system architecture for the new microservices platform',
    });
    expect(res.status).toBe(200);

    const body = res.body as Record<string, unknown>;
    expect(body.tier).toBe('opus');
  });

  it('POST /route routes simple tasks to haiku', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'fix typo in the readme file',
    });
    expect(res.status).toBe(200);

    const body = res.body as Record<string, unknown>;
    expect(body.tier).toBe('haiku');
  });

  it('POST /route defaults to sonnet for ambiguous tasks', async () => {
    const res = await request(port, 'POST', '/route', {
      taskDescription: 'update the user profile page',
    });
    expect(res.status).toBe(200);

    const body = res.body as Record<string, unknown>;
    expect(body.tier).toBe('sonnet');
  });

  it('POST /route rejects missing taskDescription', async () => {
    const res = await request(port, 'POST', '/route', {});
    expect(res.status).toBe(400);
  });

  // --- /learn ---

  it('POST /learn stores trajectory and returns ID', async () => {
    const res = await request(port, 'POST', '/learn', {
      sessionId: 1,
      taskDescription: 'analyze authentication module',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
      findingsCount: 3,
      linesAnalyzed: 200,
      totalLines: 500,
    });
    expect(res.status).toBe(200);

    const body = res.body as Record<string, unknown>;
    expect(typeof body.trajectoryId).toBe('number');
    expect(typeof body.quality).toBe('number');
    expect(body.quality).toBeGreaterThan(0);
    expect(body.quality).toBeLessThanOrEqual(1);
  });

  it('POST /learn increments trajectory count', async () => {
    await request(port, 'POST', '/learn', {
      sessionId: 1,
      taskDescription: 'task one',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
    });
    await request(port, 'POST', '/learn', {
      sessionId: 1,
      taskDescription: 'task two',
      model: 'claude-sonnet-4-6',
      outcome: 'success',
    });

    const statsRes = await request(port, 'GET', '/stats');
    const stats = statsRes.body as Record<string, unknown>;
    expect(stats.trajectoryCount).toBe(2);
  });

  it('POST /learn records divergence when recommended != actual', async () => {
    const res = await request(port, 'POST', '/learn', {
      sessionId: 1,
      taskDescription: 'analyze code',
      model: 'claude-opus-4-6',
      recommendedModel: 'claude-sonnet-4-6',
      outcome: 'success',
    });
    expect(res.status).toBe(200);

    const body = res.body as Record<string, unknown>;
    expect(body.divergence).toBe(true);

    // Verify divergence recorded in DB
    const row = server.db!.db.prepare(
      'SELECT * FROM routing_divergences WHERE session_id = 1'
    ).get() as Record<string, unknown> | undefined;
    expect(row).toBeDefined();
    expect(row!.recommended_model).toBe('claude-sonnet-4-6');
    expect(row!.actual_model).toBe('claude-opus-4-6');
  });

  it('POST /learn computes quality using ADR-003 formula', async () => {
    // High quality: 3 findings, full depth, high severity
    const high = await request(port, 'POST', '/learn', {
      sessionId: 1,
      taskDescription: 'deep security audit',
      model: 'claude-opus-4-6',
      outcome: 'success',
      findingsCount: 5,
      linesAnalyzed: 500,
      totalLines: 500,
      hasHighSeverity: true,
    });
    const highBody = high.body as { quality: number };
    expect(highBody.quality).toBe(1); // capped at 1.0

    // Low quality: failure, no findings
    const low = await request(port, 'POST', '/learn', {
      sessionId: 1,
      taskDescription: 'failed task',
      model: 'claude-haiku-4-5-20251001',
      outcome: 'failure',
    });
    const lowBody = low.body as { quality: number };
    expect(lowBody.quality).toBeLessThan(highBody.quality);
  });

  it('POST /learn rejects missing required fields', async () => {
    const res = await request(port, 'POST', '/learn', { sessionId: 1 });
    expect(res.status).toBe(400);
  });

  // --- 404 ---

  it('returns 404 for unknown endpoints', async () => {
    const res = await request(port, 'GET', '/nonexistent');
    expect(res.status).toBe(404);
  });
});

describe('SidecarServer issue fixes', () => {
  let server: SidecarServer;
  let dir: string;

  beforeEach(() => {
    dir = tmpDir();
  });

  afterEach(async () => {
    if (server) {
      try { await server.stop(); } catch { /* may already be stopped */ }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // #146: inFlightRegistry is private — TypeScript enforces at compile time.
  // This test verifies the typed interface does not expose it by checking
  // that a type-level access would be an error (compile-time guarantee).
  // At runtime, we verify it exists internally but is not on the public API type.
  it('inFlightRegistry is declared private and not part of the public API (#146)', () => {
    server = new SidecarServer({
      port: 0,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });
    // Verify the property exists internally (it was previously readonly, now private readonly)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((server as any).inFlightRegistry).toBeDefined();
    // TypeScript prevents: server.inFlightRegistry — this is a compile-time check.
    // The fact that this file compiles without accessing server.inFlightRegistry
    // (and the field is declared `private`) proves the fix is in place.
    // @ts-expect-error — accessing private property should be a TS error
    void server.inFlightRegistry;
  });

  // #149: stop() should call forceLearn() before dispose()
  it('stop() calls recorder.forceLearn() before dispose (#149)', async () => {
    const testPort = 17428 + Math.floor(Math.random() * 1000);
    server = new SidecarServer({
      port: testPort,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });
    await server.start();

    // Spy on the recorder's forceLearn and dispose via the private field
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const serverAny = server as any;
    const recorder = serverAny.recorder;
    const forceLearnSpy = vi.spyOn(recorder, 'forceLearn');
    const disposeSpy = vi.spyOn(recorder, 'dispose');

    await server.stop();

    expect(forceLearnSpy).toHaveBeenCalled();
    expect(disposeSpy).toHaveBeenCalled();
    // forceLearn must be called before dispose
    const forceLearnOrder = forceLearnSpy.mock.invocationCallOrder[0]!;
    const disposeOrder = disposeSpy.mock.invocationCallOrder[0]!;
    expect(forceLearnOrder).toBeLessThan(disposeOrder);
  });

  // #164: wake() re-checks embedding quality
  it('wake() re-checks embedding quality after re-initializing accelerator (#164)', async () => {
    const testPort = 17428 + Math.floor(Math.random() * 1000);
    server = new SidecarServer({
      port: testPort,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });
    await server.start();

    // Capture stderr to check for embedding quality log during wake
    const stderrWrites: string[] = [];
    const origWrite = process.stderr.write.bind(process.stderr);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((...args: Parameters<typeof process.stderr.write>) => {
      const msg = typeof args[0] === 'string' ? args[0] : args[0].toString();
      stderrWrites.push(msg);
      return origWrite(...args);
    });

    // Trigger sleep then wake
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const serverAny = server as any;
    await serverAny.sleep();
    expect(server.state).toBe('sleeping');

    // Clear captured writes before wake
    stderrWrites.length = 0;

    await server.wake();
    expect(server.state).toBe('running');

    // Hash embeddings fail the semantic quality check, so we expect the mock_embeddings_detected event
    const embeddingEvent = stderrWrites.find(w => w.includes('mock_embeddings_detected'));
    expect(embeddingEvent).toBeDefined();

    stderrSpy.mockRestore();
  });

  // #82: HNSW snapshot logs placeholder when serialization unavailable
  it('sleep() logs hnsw_snapshot_placeholder when writing empty index_data (#82)', async () => {
    const testPort = 17428 + Math.floor(Math.random() * 1000);
    server = new SidecarServer({
      port: testPort,
      dbPath: path.join(dir, 'harness.db'),
      pidFilePath: path.join(dir, 'harness.pid'),
    });
    await server.start();

    // Insert a vector count > 0 scenario: seed a trajectory so SONA has data,
    // but the native router won't have vectors in test (no native module).
    // Instead, mock the router's getVectorCount to return > 0
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const serverAny = server as any;
    if (serverAny.router) {
      vi.spyOn(serverAny.router, 'getVectorCount').mockReturnValue(5);
    }

    const stderrWrites: string[] = [];
    const origWrite = process.stderr.write.bind(process.stderr);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((...args: Parameters<typeof process.stderr.write>) => {
      const msg = typeof args[0] === 'string' ? args[0] : args[0].toString();
      stderrWrites.push(msg);
      return origWrite(...args);
    });

    await serverAny.sleep();

    const placeholderEvent = stderrWrites.find(w => w.includes('hnsw_snapshot_placeholder'));
    expect(placeholderEvent).toBeDefined();
    const parsed = JSON.parse(placeholderEvent!);
    expect(parsed.vectorCount).toBe(5);
    expect(parsed.detail).toContain('Native HNSW serialization unavailable');

    stderrSpy.mockRestore();
  });
});
