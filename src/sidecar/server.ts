import * as http from 'node:http';
import * as fs from 'node:fs';
import Database from 'better-sqlite3';
import { type HarnessConfig, type HealthStatus, type RouteRequest, type LearnRequest, type SidecarState } from '../shared/types.js';
import { loadConfig } from '../shared/config.js';
import { openHarnessDb } from '../shared/db.js';
import { NativeAccelerator } from './native-accelerator.js';
import { HarnessRouter } from '../routing/router.js';
import { TrajectoryRecorder } from '../learning/trajectory.js';
import { formatRouteResponse, formatLearnResponse } from '../hooks/dense-formatter.js';
import { TokenBudget, type BudgetSlot } from '../budget/token-ceiling.js';
import { CircuitBreaker } from '../resilience/circuit-breaker.js';
import { HealthManager } from '../resilience/health-manager.js';
import { RoutingPriorUpdater } from '../routing/routing-priors.js';
import { ColdStartSeeder } from '../learning/cold-start.js';
import { PatternRegistrar } from '../learning/pattern-registration.js';
import { extractTrajectories } from '../etl/extract.js';
import { transformTrajectories } from '../etl/transform.js';
import { EtlLoader } from '../etl/load.js';

export class SidecarServer {
  private server: http.Server | null = null;
  private _state: SidecarState = 'starting';
  private readonly startTime = Date.now();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  readonly config: HarnessConfig;
  readonly accelerator: NativeAccelerator;
  private harnessDb: ReturnType<typeof openHarnessDb> | null = null;
  private router: HarnessRouter | null = null;
  private recorder: TrajectoryRecorder | null = null;
  private readonly routerBreaker = new CircuitBreaker('router');
  private readonly recorderBreaker = new CircuitBreaker('recorder');
  private readonly healthManager = new HealthManager();
  private priorUpdater: RoutingPriorUpdater | null = null;
  private patternRegistrar: PatternRegistrar | null = null;
  private readonly tokenBudget = new TokenBudget();
  private divergenceCount = 0;

  constructor(configOverrides?: Partial<HarnessConfig>) {
    this.config = loadConfig(configOverrides);
    this.accelerator = new NativeAccelerator();
  }

  get state(): SidecarState { return this._state; }
  get db(): ReturnType<typeof openHarnessDb> | null { return this.harnessDb; }

  async start(): Promise<void> {
    // Check PID file — fail if another instance is running
    if (fs.existsSync(this.config.pidFilePath)) {
      const existingPid = parseInt(fs.readFileSync(this.config.pidFilePath, 'utf-8').trim(), 10);
      if (isProcessAlive(existingPid)) {
        throw new Error(`Sidecar already running at PID ${existingPid}`);
      }
      // Stale PID file — clean up
      fs.unlinkSync(this.config.pidFilePath);
    }

    // Open harness.db
    this.harnessDb = openHarnessDb(this.config.dbPath);

    // Initialize native accelerator
    await this.accelerator.initialize();

    // Initialize resilience (ADR-007)
    this.healthManager.registerComponent('router');
    this.healthManager.registerComponent('sona');
    this.healthManager.onLevelChange((from, to, reason) => {
      process.stderr.write(JSON.stringify({ event: 'degradation_change', from, to, reason, timestamp: new Date().toISOString() }) + '\n');
    });

    // Initialize router (wraps @ruvector/router if available, else keyword fallback)
    this.router = new HarnessRouter(this.accelerator, this.harnessDb);
    await this.router.initialize();
    this.healthManager.reportHealthy('router');

    // Initialize trajectory recorder
    this.recorder = new TrajectoryRecorder(this.accelerator, this.harnessDb);

    // Report SONA health (ADR-007)
    if (this.recorder.isSonaAvailable()) {
      this.healthManager.reportHealthy('sona');
    }

    // Initialize prior updater (ADR-004 Part 9)
    this.priorUpdater = new RoutingPriorUpdater(this.harnessDb);

    // Initialize pattern registrar (ADR-003 Part 7)
    this.patternRegistrar = new PatternRegistrar(this.router, this.harnessDb);

    // ETL bootstrap: seed SONA from research.db on startup (ADR-008 Part 7)
    this.bootstrapEtl();

    // Start HTTP server
    this.server = http.createServer((req, res) => this.handleRequest(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.listen(this.config.port, this.config.host, () => resolve());
      this.server!.on('error', reject);
    });

    // Write PID file
    fs.writeFileSync(this.config.pidFilePath, String(process.pid));

    this._state = 'running';
    this.resetIdleTimer();
  }

  async stop(): Promise<void> {
    this._state = 'stopping';

    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }

    if (this.recorder) {
      this.recorder.dispose();
      this.recorder = null;
    }

    if (this.harnessDb) {
      this.harnessDb.close();
      this.harnessDb = null;
    }

    // Remove PID file
    try { fs.unlinkSync(this.config.pidFilePath); } catch { /* already gone */ }
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.sleep(), this.config.idleTimeoutMs);
  }

  private sleep(): void {
    this._state = 'sleeping';
    // In a full implementation: flush HNSW snapshot, release ONNX memory, close HTTP
    // For now, just update state — auto-sleep is tracked but doesn't shut down the server
  }

  /**
   * Bootstrap ETL pipeline on startup (ADR-008 Part 7).
   * Seeds SONA from research.db if available and no trajectories exist yet.
   * Fail-open: errors are logged to stderr but do not block startup.
   */
  private bootstrapEtl(): void {
    if (!this.config.researchDbPath || !this.harnessDb) return;
    try {
      if (!fs.existsSync(this.config.researchDbPath)) return;

      const researchDb = new Database(this.config.researchDbPath, { readonly: true });
      try {
        const extracted = extractTrajectories(researchDb);
        if (extracted.length === 0) return;

        const transformed = transformTrajectories(extracted);
        const sharedEngine = this.recorder?.getSonaEngine() ?? null;
        const seeder = new ColdStartSeeder(this.accelerator, this.harnessDb, sharedEngine);
        const loader = new EtlLoader({ seeder });
        const result = loader.load(transformed);

        if (result.seededCount > 0) {
          process.stderr.write(JSON.stringify({
            event: 'etl_bootstrap',
            seeded: result.seededCount,
            patterns: result.patternsExtracted,
            durationMs: Math.round(result.durationMs),
          }) + '\n');
        }
      } finally {
        researchDb.close();
      }
    } catch (e) {
      process.stderr.write(JSON.stringify({
        event: 'etl_bootstrap_error',
        error: (e as Error).message,
      }) + '\n');
    }
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.resetIdleTimer();

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const method = req.method?.toUpperCase() ?? 'GET';

    // CORS + simple routing
    res.setHeader('Content-Type', 'application/json');

    if (method === 'GET' && url.pathname === '/health') {
      return this.handleHealth(res);
    }
    if (method === 'GET' && url.pathname === '/stats') {
      return this.handleStats(res);
    }
    if (method === 'POST' && url.pathname === '/route') {
      const acceptsText = (req.headers.accept ?? '').includes('text/plain');
      return this.handleBody(req, res, (body) => this.handleRoute(body, res, acceptsText));
    }
    if (method === 'POST' && url.pathname === '/learn') {
      const acceptsText = (req.headers.accept ?? '').includes('text/plain');
      return this.handleBody(req, res, (body) => this.handleLearn(body, res, acceptsText));
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'not_found' }));
  }

  private handleHealth(res: http.ServerResponse): void {
    const memUsage = process.memoryUsage();
    const status: HealthStatus = {
      state: this._state,
      level: this.accelerator.level,
      uptime: Math.floor((Date.now() - this.startTime) / 1000),
      memoryMb: Math.round(memUsage.heapUsed / 1024 / 1024),
      nativeModules: this.accelerator.getNativeModules() as string[],
      missingModules: this.accelerator.getMissingModules() as string[],
    };
    res.writeHead(200);
    res.end(JSON.stringify(status));
  }

  private handleStats(res: http.ServerResponse): void {
    if (!this.harnessDb) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'db_not_ready' }));
      return;
    }
    const stats = {
      trajectoryCount: this.harnessDb.getTrajectoryCount(),
      patternCount: this.harnessDb.getPatternCount(),
      routerStats: this.router?.getStats() ?? null,
      patternRegistrarAvailable: this.patternRegistrar !== null,
    };
    res.writeHead(200);
    res.end(JSON.stringify(stats));
  }

  private handleRoute(body: string, res: http.ServerResponse, acceptsText: boolean): void {
    if (!this.router) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'router_not_ready' }));
      return;
    }

    let request: RouteRequest;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      request = normalizeRouteRequest(parsed);
      if (!request.taskDescription) throw new Error('taskDescription required');
    } catch (e) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'invalid_request', detail: (e as Error).message }));
      return;
    }

    // Circuit breaker check (ADR-007)
    if (!this.routerBreaker.allowRequest()) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'router_circuit_open' }));
      return;
    }

    let routeResult;
    try {
      routeResult = this.router.route(request);
      this.routerBreaker.recordSuccess();
    } catch (e) {
      this.routerBreaker.recordFailure();
      this.healthManager.reportFailed('router');
      res.writeHead(500);
      res.end(JSON.stringify({ error: 'route_failed', detail: (e as Error).message }));
      return;
    }

    // Assemble enrichment via TokenBudget (ADR-004 §004.3)
    const slots: BudgetSlot[] = [
      { priority: 1, tag: 'ROUTE', content: `model=${routeResult.tier} confidence=${routeResult.confidence} basis=${routeResult.reason}`, maxTokens: this.tokenBudget.slotBudgets.routing },
    ];
    // Add enrichment data as lower-priority slots if available
    if (routeResult.enrichment) {
      for (const [key, value] of Object.entries(routeResult.enrichment)) {
        slots.push({ priority: 5, tag: key.toUpperCase(), content: `${key}=${value}`, maxTokens: this.tokenBudget.slotBudgets.session });
      }
    }
    const assembled = this.tokenBudget.assemble(slots);

    const response = {
      ...routeResult,
      totalTokens: assembled.totalTokens,
      droppedPriorities: assembled.droppedPriorities,
    };

    if (acceptsText) {
      res.setHeader('Content-Type', 'text/plain');
      res.writeHead(200);
      res.end(formatRouteResponse(response));
    } else {
      res.writeHead(200);
      res.end(JSON.stringify(response));
    }
  }

  private handleLearn(body: string, res: http.ServerResponse, acceptsText: boolean): void {
    if (!this.recorder) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'recorder_not_ready' }));
      return;
    }

    let request: LearnRequest;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      request = normalizeLearnRequest(parsed);
      if (!request.taskDescription) throw new Error('taskDescription required');
      if (!request.model) throw new Error('model required');
    } catch (e) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'invalid_request', detail: (e as Error).message }));
      return;
    }

    // Circuit breaker check (ADR-007)
    if (!this.recorderBreaker.allowRequest()) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'recorder_circuit_open' }));
      return;
    }

    let response;
    try {
      response = this.recorder.record(request);
      this.recorderBreaker.recordSuccess();
    } catch (e) {
      this.recorderBreaker.recordFailure();
      this.healthManager.reportFailed('sona');
      res.writeHead(500);
      res.end(JSON.stringify({ error: 'learn_failed', detail: (e as Error).message }));
      return;
    }

    // Trigger prior update every 10 divergences (ADR-004: periodic, not per-request)
    if (response.divergence && this.priorUpdater && this.router) {
      this.divergenceCount++;
      if (this.divergenceCount % 10 === 0) {
        try {
          const adjustments = this.priorUpdater.computeAdjustments();
          if (adjustments.length > 0) {
            this.router.applyPriorAdjustments(adjustments);
          }
        } catch { /* fail-open: prior update failure is non-fatal */ }
      }
    }

    if (acceptsText) {
      res.setHeader('Content-Type', 'text/plain');
      res.writeHead(200);
      res.end(formatLearnResponse(response));
    } else {
      res.writeHead(200);
      res.end(JSON.stringify(response));
    }
  }

  private handleBody(req: http.IncomingMessage, res: http.ServerResponse, handler: (body: string) => void): void {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('error', () => {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'request_error' }));
    });
    req.on('end', () => {
      try {
        handler(Buffer.concat(chunks).toString());
      } catch (e) {
        if (!res.headersSent) {
          res.writeHead(500);
          res.end(JSON.stringify({ error: 'internal_error', detail: (e as Error).message }));
        }
      }
    });
  }
}

/**
 * Normalize a raw JSON payload into a RouteRequest.
 * Accepts both direct { taskDescription } and Claude hook format { tool_input: { description } }.
 */
function normalizeRouteRequest(parsed: Record<string, unknown>): RouteRequest {
  if (parsed.taskDescription) {
    return parsed as unknown as RouteRequest;
  }
  const toolInput = parsed.tool_input as Record<string, unknown> | undefined;
  if (toolInput?.description) {
    return {
      taskDescription: String(toolInput.description),
      sessionId: parsed.sessionId as number | undefined,
      agentType: parsed.agentType as string | undefined,
      taskCategory: parsed.taskCategory as string | undefined,
    };
  }
  throw new Error('taskDescription required');
}

/**
 * Normalize a raw JSON payload into a LearnRequest.
 * Accepts both direct { taskDescription, model, outcome } and Claude hook format.
 */
function normalizeLearnRequest(parsed: Record<string, unknown>): LearnRequest {
  if (parsed.taskDescription && parsed.model) {
    return parsed as unknown as LearnRequest;
  }
  const toolInput = parsed.tool_input as Record<string, unknown> | undefined;
  const toolResult = parsed.tool_result as Record<string, unknown> | undefined;
  if (toolInput?.description) {
    return {
      taskDescription: String(toolInput.description),
      model: String(parsed.model ?? toolResult?.model ?? 'claude-sonnet-4-6'),
      outcome: (toolResult?.outcome as LearnRequest['outcome']) ?? 'success',
      sessionId: (parsed.sessionId as number) ?? 0,
      recommendedModel: parsed.recommendedModel as string | undefined,
      taskCategory: parsed.taskCategory as string | undefined,
      findingsCount: toolResult?.findingsCount as number | undefined,
      linesAnalyzed: toolResult?.linesAnalyzed as number | undefined,
      totalLines: toolResult?.totalLines as number | undefined,
      hasHighSeverity: toolResult?.hasHighSeverity as boolean | undefined,
      durationMs: toolResult?.durationMs as number | undefined,
    };
  }
  throw new Error('taskDescription required');
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
