import * as http from 'node:http';
import * as fs from 'node:fs';
import Database from 'better-sqlite3';
import { type HarnessConfig, type HealthStatus, type RouteRequest, type RouteResponse, type LearnRequest, type SidecarState, DegradationLevel } from '../shared/types.js';
import { loadConfig } from '../shared/config.js';
import { openHarnessDb } from '../shared/db.js';
import { NativeAccelerator } from './native-accelerator.js';
import { HarnessRouter } from '../routing/router.js';
import { TrajectoryRecorder } from '../learning/trajectory.js';
import { formatRouteResponse, formatLearnResponse } from '../hooks/dense-formatter.js';
import { TokenBudget, type BudgetSlot } from '../budget/token-ceiling.js';
import { CircuitBreaker } from '../resilience/circuit-breaker.js';
import { HealthManager } from '../resilience/health-manager.js';
import { AccuracyGatedBreaker } from '../resilience/accuracy-gated-breaker.js';
import { SessionTrajectoryBuffer } from '../resilience/session-trajectory-buffer.js';
import { RoutingPriorUpdater } from '../routing/routing-priors.js';
import { ColdStartSeeder } from '../learning/cold-start.js';
import { PatternRegistrar } from '../learning/pattern-registration.js';
import { DriftDetector } from '../routing/drift-detection.js';
import { EventDedup } from '../routing/event-dedup.js';
import { DbWriteDedup } from '../routing/db-write-dedup.js';
import { addWorkflowPrefix, extractWorkflowPrefix } from '../resilience/workflow-prefix.js';
import { InFlightRegistry } from '../routing/in-flight-registry.js';
import { verifyEmbeddingQuality } from '../resilience/embedding-quality.js';
import { hashEmbed } from '../shared/hash-embed.js';
import { normalizeRouteRequest, normalizeLearnRequest, isProcessAlive } from './request-normalizers.js';
import { extractTrajectories } from '../etl/extract.js';
import { transformTrajectories } from '../etl/transform.js';
import { EtlLoader } from '../etl/load.js';
import { MetricsCollector } from '../budget/metrics-collector.js';
import { filterSlotsForAgent } from '../budget/slot-filter.js';
import { getTierBudget } from '../budget/tier-budget.js';
import { MemoryCeiling } from '../budget/memory-ceiling.js';
import { ThreatDetectionService } from '../resilience/threat-detection.js';
import { ManifestFormatter } from '../index/manifest-formatter.js';
import { WorkerDaemon } from './worker-daemon.js';
import { DependencyGraphQuerier } from '../routing/dependency-graph.js';

const MAX_BODY_SIZE = 1024 * 1024; // 1MB request body limit (ADR-001 safety)

/** Minimal interface for symbol rebuild on session init (ADR-008 Phase 2). */
export interface InitRebuilderLike {
  rebuild(db: ReturnType<typeof openHarnessDb>): { symbolsAdded: number };
}

/** Minimal interface for EWC snapshot loading on session init (ADR-008 Phase 2). */
export interface InitEwcManagerLike {
  load(db: ReturnType<typeof openHarnessDb>): void;
  getStats(): { snapshotCount: number };
}

/** Dependencies injected for /init endpoint (ADR-008 Phase 2). */
export interface InitDeps {
  readonly rebuilder?: InitRebuilderLike;
  readonly ewcManager?: InitEwcManagerLike;
}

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
  private readonly accuracyBreaker = new AccuracyGatedBreaker();
  readonly sessionBuffer = new SessionTrajectoryBuffer();
  private readonly driftDetector = new DriftDetector();
  private readonly eventDedup = new EventDedup();
  private readonly dbWriteDedup = new DbWriteDedup();
  private priorUpdater: RoutingPriorUpdater | null = null;
  private patternRegistrar: PatternRegistrar | null = null;
  private readonly tokenBudget = new TokenBudget();
  private metricsCollector: MetricsCollector | null = null;
  private memoryCeiling: MemoryCeiling | null = null;
  private readonly threatDetection = new ThreatDetectionService();
  private readonly manifestFormatter = new ManifestFormatter();
  private depGraphQuerier: DependencyGraphQuerier | null = null;
  private readonly inFlightRegistry = new InFlightRegistry();
  private workerDaemon: WorkerDaemon | null = null;
  private initDeps: InitDeps = {};

  constructor(configOverrides?: Partial<HarnessConfig>) {
    this.config = loadConfig(configOverrides);
    this.accelerator = new NativeAccelerator();
  }

  get state(): SidecarState { return this._state; }
  get db(): ReturnType<typeof openHarnessDb> | null { return this.harnessDb; }

  /** Inject optional init-time dependencies (rebuilder, EWC manager) for /init endpoint. */
  setInitDeps(deps: InitDeps): void {
    this.initDeps = deps;
  }

  async start(): Promise<void> {
    // Check PID file — fail if another instance is running (ADR-007 Part 5: PID:PORT format)
    if (fs.existsSync(this.config.pidFilePath)) {
      const content = fs.readFileSync(this.config.pidFilePath, 'utf-8').trim();
      const parts = content.split(':');
      const existingPid = parseInt(parts[0] ?? '', 10);
      const existingPort = parts[1] !== undefined ? parseInt(parts[1], 10) : undefined;
      if (!isNaN(existingPid) && isProcessAlive(existingPid)) {
        const portInfo = existingPort !== undefined ? ` on port ${existingPort}` : '';
        throw new Error(`Sidecar already running at PID ${existingPid}${portInfo}`);
      }
      // Stale PID file — clean up
      fs.unlinkSync(this.config.pidFilePath);
    }

    // Open harness.db
    this.harnessDb = openHarnessDb(this.config.dbPath);
    this.sessionBuffer.setDb(this.harnessDb);

    // Initialize native accelerator
    await this.accelerator.initialize();

    // Load HNSW snapshot from harness.db if exists (ADR-001 startup step 5)
    try {
      const snapshot = this.harnessDb.db.prepare(
        'SELECT index_data, vector_count FROM hnsw_snapshot WHERE id = 1'
      ).get() as { index_data: Buffer; vector_count: number } | undefined;
      if (snapshot && snapshot.vector_count > 0) {
        process.stderr.write(JSON.stringify({
          event: 'hnsw_snapshot_loaded',
          vectorCount: snapshot.vector_count,
        }) + '\n');
      }
    } catch { /* non-fatal — snapshot loading is best-effort */ }

    // Initialize resilience (ADR-007) — register all components
    this.healthManager.registerComponent('router');
    this.healthManager.registerComponent('sona');
    this.healthManager.registerComponent('symbolIndex');
    this.healthManager.onLevelChange((from, to, reason) => {
      process.stderr.write(JSON.stringify({ event: 'degradation_change', from, to, reason, timestamp: new Date().toISOString() }) + '\n');
    });

    // Startup capability report (ADR-007 Part 1, M5)
    // Probe each component via NativeAccelerator and report achievable degradation level
    const capabilities = this.accelerator.getCapabilities();
    const componentProbes: Record<string, boolean> = {};
    for (const cap of capabilities) {
      componentProbes[cap.name] = cap.available;
    }
    process.stderr.write(JSON.stringify({
      event: 'startup_capability',
      nativeModules: this.accelerator.getNativeModules(),
      missingModules: this.accelerator.getMissingModules(),
      componentProbes,
      achievableLevel: this.accelerator.level,
      achievableLevelName: DegradationLevel[this.accelerator.level],
      healthState: this.healthManager.getComponentHealth(),
      timestamp: new Date().toISOString(),
    }) + '\n');

    // Initialize router (wraps @ruvector/router if available, else keyword fallback)
    this.router = new HarnessRouter(this.accelerator, this.harnessDb);
    await this.router.initialize();
    this.healthManager.reportHealthy('router');

    // Initialize dependency graph querier (ADR-004 D12, ADR-006)
    this.depGraphQuerier = new DependencyGraphQuerier(this.harnessDb);

    // Mock embedding detection (ADR-007 Part 2, M6)
    // Hash-based embeddings are non-semantic; if detected, block learned routing
    const embeddingsValid = await verifyEmbeddingQuality(hashEmbed);
    this.healthManager.updateEmbeddingsValid(embeddingsValid);
    if (!embeddingsValid) {
      process.stderr.write(JSON.stringify({
        event: 'mock_embeddings_detected',
        detail: 'Hash-based embeddings failed semantic sanity check — learned routing blocked',
        timestamp: new Date().toISOString(),
      }) + '\n');
    }

    // Initialize trajectory recorder
    this.recorder = new TrajectoryRecorder(this.accelerator, this.harnessDb, {
      patternRegistrar: null, // Set below after PatternRegistrar is created
    });

    // Report SONA health (ADR-007)
    if (this.recorder.isSonaAvailable()) {
      this.healthManager.reportHealthy('sona');
    }

    // Initialize prior updater (ADR-004 Part 9)
    this.priorUpdater = new RoutingPriorUpdater(this.harnessDb);

    // Initialize pattern registrar (ADR-003 Part 7)
    this.patternRegistrar = new PatternRegistrar(this.router, this.harnessDb);
    // Wire the pattern registrar back into the recorder for background learning
    this.recorder.setPatternRegistrar(this.patternRegistrar);

    // ETL bootstrap: seed SONA from research.db on startup (ADR-008 Part 7)
    this.bootstrapEtl();

    // Initialize metrics collector (ADR-005 B1)
    this.metricsCollector = new MetricsCollector(this.harnessDb);

    // Initialize memory ceiling enforcement (ADR-005 B3)
    this.memoryCeiling = new MemoryCeiling(this.harnessDb, this.metricsCollector, {
      maxRssMb: this.config.maxMemoryMb,
    });
    this.memoryCeiling.startPeriodicCheck();

    // Start HTTP server
    this.server = http.createServer((req, res) => this.handleRequest(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.listen(this.config.port, this.config.host, () => resolve());
      this.server!.on('error', reject);
    });

    // Write PID file with port (ADR-007 Part 5: PID:PORT format for stale recovery)
    fs.writeFileSync(this.config.pidFilePath, `${process.pid}:${this.config.port}`);

    // Start worker daemon for periodic SONA consolidation (ADR-003, ADR-001)
    this.workerDaemon = new WorkerDaemon({
      getSonaEngine: () => this.recorder?.getSonaEngine() ?? null,
      getHealthLevel: () => this.healthManager.level,
      getInFlightCount: () => this.inFlightRegistry.getActiveCount(),
      onConsolidation: () => {
        // After tick, register any new patterns (ADR-003 Part 7)
        if (this.patternRegistrar && this.recorder) {
          const sona = this.recorder.getSonaEngine();
          if (sona) {
            const patterns = sona.getPatterns();
            if (patterns.length > 0) {
              this.patternRegistrar.registerPatterns(patterns);
            }
          }
        }
      },
    });
    this.workerDaemon.start();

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

    if (this.memoryCeiling) {
      this.memoryCeiling.stopPeriodicCheck();
      this.memoryCeiling = null;
    }

    // Stop worker daemon first — flushes SONA via forceLearn before HNSW snapshot (ADR-001 shutdown order)
    if (this.workerDaemon) {
      this.workerDaemon.stop();
      this.workerDaemon = null;
    }

    // Write final HNSW snapshot after SONA flush, before closing DB (ADR-001 shutdown step 2)
    // index_data is an empty buffer — native HNSW serialization not yet available (ADR-006 Phase 2).
    // The vector_count is preserved so wake() knows how many vectors were active.
    if (this.harnessDb && this.router) {
      try {
        const vectorCount = this.router.getVectorCount();
        if (vectorCount > 0) {
          this.harnessDb.db.prepare(
            'INSERT OR REPLACE INTO hnsw_snapshot (id, index_data, vector_count, snapshot_timestamp) VALUES (1, ?, ?, datetime(\'now\'))'
          ).run(Buffer.alloc(0), vectorCount);
          process.stderr.write(JSON.stringify({
            event: 'hnsw_snapshot_placeholder',
            detail: 'Native HNSW serialization unavailable — writing empty index_data with vector count only',
            vectorCount,
            timestamp: new Date().toISOString(),
          }) + '\n');
        }
      } catch { /* non-fatal */ }
    }

    // Flush pending trajectories before disposing recorder (ADR-001 shutdown, mirrors sleep() behavior)
    if (this.recorder) {
      try { this.recorder.forceLearn(); } catch { /* non-fatal */ }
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

  private async sleep(): Promise<void> {
    this._state = 'sleeping';

    // 1. Flush HNSW snapshot (ADR-001 Sleep step 1)
    // index_data is an empty buffer — native HNSW serialization not yet available (ADR-006 Phase 2).
    // The vector_count is preserved so wake() knows how many vectors were active.
    if (this.harnessDb && this.router) {
      try {
        const vectorCount = this.router.getVectorCount();
        if (vectorCount > 0) {
          this.harnessDb.db.prepare(
            'INSERT OR REPLACE INTO hnsw_snapshot (id, index_data, vector_count, snapshot_timestamp) VALUES (1, ?, ?, datetime(\'now\'))'
          ).run(Buffer.alloc(0), vectorCount);
          process.stderr.write(JSON.stringify({
            event: 'hnsw_snapshot_placeholder',
            detail: 'Native HNSW serialization unavailable — writing empty index_data with vector count only',
            vectorCount,
            timestamp: new Date().toISOString(),
          }) + '\n');
        }
      } catch { /* non-fatal */ }
    }

    // 2. Flush pending trajectories (ADR-001 Sleep step 2)
    if (this.recorder) {
      try { this.recorder.forceLearn(); } catch { /* non-fatal */ }
    }

    // 3. Serialize SONA state to metadata table (ADR-005 Auto-Sleep)
    if (this.harnessDb && this.recorder) {
      try {
        const sonaStats = this.recorder.getSonaStats();
        if (sonaStats) {
          this.harnessDb.db.prepare(
            'INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)'
          ).run('sona_state', JSON.stringify(sonaStats));
        }
      } catch { /* non-fatal */ }
    }

    // 4. Stop worker daemon during sleep (consolidation not needed while sleeping)
    if (this.workerDaemon) {
      this.workerDaemon.stop();
      this.workerDaemon = null;
    }

    // 5. Stop memory ceiling checks
    if (this.memoryCeiling) {
      this.memoryCeiling.stopPeriodicCheck();
    }

    // 6. Release native module memory (ADR-001 Sleep step 3, ADR-005 Auto-Sleep)
    this.accelerator.releaseMemory();

    // 7. Close HTTP server (ADR-001 Sleep step 4)
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }

    process.stderr.write(JSON.stringify({
      event: 'sidecar_sleep',
      timestamp: new Date().toISOString(),
    }) + '\n');
    // Process stays alive at minimal footprint (ADR-001 Sleep step 5)
  }

  /** Wake from sleep: re-bind HTTP server and resume (ADR-001 Wake). */
  async wake(): Promise<void> {
    if (this._state !== 'sleeping') return;
    this._state = 'starting';

    // 1. Re-bind HTTP server (ADR-001 Wake step 1)
    this.server = http.createServer((req, res) => this.handleRequest(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.listen(this.config.port, this.config.host, () => resolve());
      this.server!.on('error', reject);
    });

    // 2. Reload HNSW snapshot from harness.db (ADR-001 Wake step 2)
    if (this.harnessDb) {
      try {
        const snapshot = this.harnessDb.db.prepare(
          'SELECT index_data, vector_count FROM hnsw_snapshot WHERE id = 1'
        ).get() as { index_data: Buffer; vector_count: number } | undefined;
        if (snapshot && snapshot.vector_count > 0) {
          process.stderr.write(JSON.stringify({
            event: 'hnsw_snapshot_loaded',
            vectorCount: snapshot.vector_count,
          }) + '\n');
        }
      } catch { /* non-fatal — snapshot loading is best-effort */ }
    }

    // 3. Re-initialize NativeAccelerator (ADR-001 Wake step 3)
    await this.accelerator.initialize();

    // 3b. Re-check embedding quality (ADR-007 Part 2, M6 — mirrors start() check)
    const embeddingsValid = await verifyEmbeddingQuality(hashEmbed);
    this.healthManager.updateEmbeddingsValid(embeddingsValid);
    if (!embeddingsValid) {
      process.stderr.write(JSON.stringify({
        event: 'mock_embeddings_detected',
        detail: 'Hash-based embeddings failed semantic sanity check — learned routing blocked',
        timestamp: new Date().toISOString(),
      }) + '\n');
    }

    // 4. Resume memory ceiling checks
    if (this.memoryCeiling) {
      this.memoryCeiling.startPeriodicCheck();
    }

    // 5. Recreate WorkerDaemon if sleep() nulled it (ADR-001 Wake lifecycle)
    if (!this.workerDaemon) {
      this.workerDaemon = new WorkerDaemon({
        getSonaEngine: () => this.recorder?.getSonaEngine() ?? null,
        getHealthLevel: () => this.healthManager.level,
        getInFlightCount: () => this.inFlightRegistry.getActiveCount(),
        onConsolidation: () => {
          if (this.patternRegistrar && this.recorder) {
            const sona = this.recorder.getSonaEngine();
            if (sona) {
              const patterns = sona.getPatterns();
              if (patterns.length > 0) {
                this.patternRegistrar.registerPatterns(patterns);
              }
            }
          }
        },
      });
      this.workerDaemon.start();
    }

    this._state = 'running';
    this.resetIdleTimer();

    process.stderr.write(JSON.stringify({
      event: 'sidecar_wake',
      timestamp: new Date().toISOString(),
    }) + '\n');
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
      const xSessionId = req.headers['x-session-id'] as string | undefined;
      return this.handleBody(req, res, (body) => this.handleRoute(body, res, acceptsText, xSessionId));
    }
    if (method === 'POST' && url.pathname === '/learn') {
      const acceptsText = (req.headers.accept ?? '').includes('text/plain');
      return this.handleBody(req, res, (body) => this.handleLearn(body, res, acceptsText));
    }
    if (method === 'POST' && url.pathname === '/record') {
      return this.handleBody(req, res, (body) => this.handleRecord(body, res));
    }
    if (method === 'POST' && url.pathname === '/guard') {
      return this.handleBody(req, res, (body) => this.handleGuard(body, res));
    }
    if (method === 'GET' && url.pathname === '/manifest') {
      return this.handleManifest(url, res);
    }
    if (method === 'POST' && url.pathname === '/init') {
      return this.handleInit(res);
    }
    if (method === 'POST' && url.pathname === '/shutdown') {
      return this.handleShutdown(res);
    }
    if (method === 'GET' && url.pathname === '/query') {
      res.writeHead(501);
      res.end(JSON.stringify({ error: 'not_implemented', message: 'GET /query is planned for Phase 3' }));
      return;
    }
    if (method === 'POST' && url.pathname === '/consolidate') {
      res.writeHead(501);
      res.end(JSON.stringify({ error: 'not_implemented', message: 'POST /consolidate is planned for Phase 3' }));
      return;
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
    // Compute core metrics (ADR-005 B1)
    const coreMetrics = this.metricsCollector?.computeAll() ?? null;

    const stats = {
      trajectoryCount: this.harnessDb.getTrajectoryCount(),
      patternCount: this.harnessDb.getPatternCount(),
      routerStats: this.router?.getStats() ?? null,
      patternRegistrarAvailable: this.patternRegistrar !== null,
      accuracyBreaker: {
        tripped: this.accuracyBreaker.tripped,
        accuracy: this.accuracyBreaker.getLearnedAccuracy(),
        trippedWorkflows: this.accuracyBreaker.getTrippedWorkflows(),
      },
      driftStats: this.driftDetector.getStats(),
      eventDedupStats: this.eventDedup.getStats(),
      dbWriteDedupStats: this.dbWriteDedup.getStats(),
      metrics: coreMetrics,
    };
    res.writeHead(200);
    res.end(JSON.stringify(stats));
  }

  /** ADR-008 Phase 2: Session init — rebuild symbols, load EWC, return readiness. */
  private handleInit(res: http.ServerResponse): void {
    let symbolCount = 0;
    let symbolStatus = '0';
    let ewcSnapshotCount = 0;
    let ewcStatus = '0';

    // Trigger incremental symbol rebuild if rebuilder is available
    if (this.initDeps.rebuilder && this.harnessDb) {
      try {
        const result = this.initDeps.rebuilder.rebuild(this.harnessDb);
        symbolCount = result.symbolsAdded;
        symbolStatus = String(symbolCount);
      } catch (e) {
        symbolStatus = 'error';
        process.stderr.write(JSON.stringify({
          event: 'init_rebuild_error',
          error: (e as Error).message,
        }) + '\n');
      }
    }

    // Load EWC Fisher snapshots if EWC manager is available
    if (this.initDeps.ewcManager && this.harnessDb) {
      try {
        this.initDeps.ewcManager.load(this.harnessDb);
        ewcSnapshotCount = this.initDeps.ewcManager.getStats().snapshotCount;
        ewcStatus = String(ewcSnapshotCount);
      } catch (e) {
        ewcStatus = 'error';
        process.stderr.write(JSON.stringify({
          event: 'init_ewc_error',
          error: (e as Error).message,
        }) + '\n');
      }
    }

    const dense = `[HARNESS v1] init\n[STATUS] ready symbols=${symbolStatus} ewc_snapshots=${ewcStatus}`;

    res.setHeader('Content-Type', 'text/plain');
    res.writeHead(200);
    res.end(dense);
  }

  /** ADR-001/002: POST /shutdown — gracefully shut down the sidecar. */
  private handleShutdown(res: http.ServerResponse): void {
    const dense = '[HARNESS v1] shutdown accepted';
    res.setHeader('Content-Type', 'text/plain');
    res.writeHead(200);
    res.end(dense);

    // Schedule graceful stop after response is sent
    setImmediate(() => {
      this.stop().catch((err) => {
        process.stderr.write(JSON.stringify({
          event: 'shutdown_error',
          error: (err as Error).message,
        }) + '\n');
      });
    });
  }

  private handleRoute(body: string, res: http.ServerResponse, acceptsText: boolean, _xSessionId?: string): void {
    if (!this.router) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'router_not_ready' }));
      return;
    }

    let request: RouteRequest;
    let targetFile: string | undefined;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(body) as Record<string, unknown>;
      request = normalizeRouteRequest(parsed);
      if (!request.taskDescription) throw new Error('taskDescription required');
      // ADR-006 Part 6: optional targetFile for manifest enrichment
      if (typeof parsed.targetFile === 'string' && parsed.targetFile) {
        targetFile = parsed.targetFile;
      }
    } catch (e) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'invalid_request', detail: (e as Error).message }));
      return;
    }

    // D13 Layer 1: In-flight registry check (ADR-004 Part 6)
    // If the request provides sessionId and fileId, check for duplicate/in-flight work
    const fileId = typeof parsed.fileId === 'number' ? parsed.fileId as number : undefined;
    const depth = typeof parsed.depth === 'string'
      ? parsed.depth as 'SURFACE' | 'DEEP'
      : 'SURFACE';
    if (request.sessionId !== undefined && fileId !== undefined) {
      const action = this.inFlightRegistry.checkAndRegister(
        request.sessionId, fileId, depth, request.agentType ?? '',
      );
      if (action === 'skip') {
        res.writeHead(200);
        res.end(JSON.stringify({ skipped: true, reason: 'in-flight or completed at equal/greater depth' }));
        return;
      }
      if (action === 'queue') {
        res.writeHead(200);
        res.end(JSON.stringify({ queued: true, reason: 'same work already in-flight' }));
        return;
      }
      // 'dispatch' and 'deepen' proceed normally
    }

    // Circuit breaker check (ADR-007)
    if (!this.routerBreaker.allowRequest()) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'router_circuit_open' }));
      return;
    }

    // Apply workflow prefix (ADR-007 Part 4)
    const prefixedRequest: RouteRequest = {
      ...request,
      taskDescription: addWorkflowPrefix(request.taskDescription),
    };

    let routeResult;
    try {
      // Check accuracy-gated breaker per workflow (ADR-007 K34, B7)
      const routeWorkflow = extractWorkflowPrefix(request.taskDescription).prefix;
      if (!this.accuracyBreaker.shouldUseLearnedRouting(routeWorkflow)) {
        routeResult = this.router.route(request); // unprefixed, keyword fallback
      } else {
        routeResult = this.router.route(prefixedRequest);
      }
      this.routerBreaker.recordSuccess();
    } catch (e) {
      this.routerBreaker.recordFailure();
      this.healthManager.reportFailed('router');
      res.writeHead(500);
      res.end(JSON.stringify({ error: 'route_failed', detail: (e as Error).message }));
      return;
    }

    // Inject drift canary (ADR-004 Part 5)
    const canary = this.driftDetector.createCanary(request.taskDescription);

    // Assemble enrichment via TokenBudget (ADR-004 §004.3, D12 priority order)
    // Priority 6 = Routing metadata, Priority 7 = Session context (drop first)
    const allSlots: BudgetSlot[] = [
      { priority: 6, tag: 'ROUTING', content: `model=${routeResult.tier} confidence=${routeResult.confidence} basis=${routeResult.reason}`, maxTokens: this.tokenBudget.slotBudgets.routing },
      { priority: 7, tag: 'META', content: `canary=${canary.nonce}`, maxTokens: this.tokenBudget.slotBudgets.learning },
    ];
    // Add enrichment sections as slots with appropriate budgets (ADR-004 D12)
    if (routeResult.enrichment) {
      for (const section of routeResult.enrichment) {
        allSlots.push({ priority: section.priority, tag: section.tag, content: section.content, maxTokens: section.tokens });
      }
    }

    // ADR-006 Part 6: Manifest enrichment (Priority 5 — first thing dropped under budget pressure)
    if (targetFile && this.harnessDb) {
      try {
        const manifest = this.manifestFormatter.formatManifest(targetFile, this.harnessDb);
        if (manifest) {
          const manifestTokens = Math.ceil(manifest.length / 4);
          allSlots.push({ priority: 5, tag: 'SYM', content: manifest, maxTokens: manifestTokens });
        }
      } catch { /* fail-open: manifest generation failure is non-fatal */ }
    }

    // ADR-004 D12 / ADR-006: Dependency graph enrichment (Priority 4)
    // Add related files from the dependency graph for richer routing context
    if (targetFile && this.depGraphQuerier) {
      try {
        const graphResult = this.depGraphQuerier.getRelatedFiles([targetFile], { maxHops: 2, maxResults: 10 });
        const depContent = this.depGraphQuerier.formatAsEnrichment(graphResult);
        if (depContent) {
          const depTokens = Math.ceil(depContent.length / 4);
          allSlots.push({ priority: 4, tag: 'DEPS', content: depContent, maxTokens: Math.min(depTokens, 200) });
        }
      } catch { /* fail-open: dependency graph failure is non-fatal */ }
    }

    // B4: Filter slots by agent type (ADR-005 progressive disclosure)
    const slots = filterSlotsForAgent(allSlots, request.agentType);

    // B6: Apply per-tier enrichment budget (ADR-004 D12)
    const tierCeiling = getTierBudget(routeResult.tier);
    const assembled = this.tokenBudget.assemble(slots, tierCeiling);

    // B1: Record overhead.tokens metric via MetricsCollector (ADR-005)
    if (this.metricsCollector) {
      try {
        this.metricsCollector.recordMetric(request.sessionId ?? null, 'overhead.tokens', assembled.totalTokens);
      } catch { /* non-fatal */ }
    }

    const response: RouteResponse = {
      ...routeResult,
      enrichment: assembled.sections.map(s => ({ priority: s.priority, tag: s.tag, content: s.content, tokens: s.tokens })),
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

    // Event dedup check — D13 Layer 2 (ADR-004 Part 7)
    // Use Claude Code's event ID if provided, fall back to content-based key
    const eventId = request.eventId ?? `${request.sessionId}:${request.taskDescription}:${request.outcome}`;
    if (!this.eventDedup.isNew(eventId)) {
      // Duplicate event — respond success but don't re-record
      res.writeHead(200);
      res.end(JSON.stringify({ trajectoryId: -1, quality: 0, divergence: false, deduplicated: true }));
      return;
    }

    // DB write dedup check — D13 Layer 3 (ADR-004 Part 8)
    if (!this.dbWriteDedup.isNewTrajectory(request.sessionId, request.taskDescription, request.outcome)) {
      res.writeHead(200);
      res.end(JSON.stringify({ trajectoryId: -1, quality: 0, divergence: false, deduplicated: true }));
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

    // Record outcome for accuracy-gated breaker (ADR-007 K34, workflow-aware)
    const isLearned = response.divergence === false;
    const isSuccess = request.outcome === 'success';
    const workflowPrefix = extractWorkflowPrefix(request.taskDescription).prefix;
    this.accuracyBreaker.recordDecision(isLearned, isSuccess, workflowPrefix);
    const accuracy = this.accuracyBreaker.getLearnedAccuracy();
    if (accuracy !== null) {
      this.healthManager.updateRoutingAccuracy(accuracy);
    }

    // Trigger prior update every 20 divergences per-category (ADR-004 D11).
    // checkAndRecompute() queries DB counts, so it survives sidecar restarts.
    if (response.divergence && this.priorUpdater && this.router) {
      try {
        const adjustments = this.priorUpdater.checkAndRecompute();
        if (adjustments.length > 0) {
          this.router.applyPriorAdjustments(adjustments);
        }
      } catch { /* fail-open: prior update failure is non-fatal */ }
    }

    if (acceptsText) {
      // Gather pattern count and buffer size for dense format (ADR-003 pseudocode)
      const patternCount = this.harnessDb?.getPatternCount() ?? 0;
      const sonaStats = this.recorder?.getSonaStats();
      const bufferSize = typeof sonaStats?.bufferSize === 'number' ? sonaStats.bufferSize : 0;
      res.setHeader('Content-Type', 'text/plain');
      res.writeHead(200);
      res.end(formatLearnResponse(response, { patternCount, bufferSize }));
    } else {
      res.writeHead(200);
      res.end(JSON.stringify(response));
    }
  }

  /** ADR-002 Part 4: Record file access events from record.sh hook. */
  private handleRecord(body: string, res: http.ServerResponse): void {
    if (!this.harnessDb) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'db_not_ready' }));
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(body) as Record<string, unknown>;
    } catch (e) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'invalid_json', detail: (e as Error).message }));
      return;
    }

    const toolName = parsed.tool_name;
    const filePath = parsed.file_path;
    const sessionId = parsed.session_id;

    if (typeof toolName !== 'string' || typeof filePath !== 'string' || typeof sessionId !== 'string') {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'invalid_request', detail: 'tool_name, file_path, and session_id are required strings' }));
      return;
    }

    const writeTools = new Set(['Write', 'Edit']);
    const accessType = writeTools.has(toolName) ? 'write' : 'read';
    const timestamp = typeof parsed.timestamp === 'string' ? parsed.timestamp : new Date().toISOString();

    try {
      this.harnessDb.db.prepare(
        'INSERT INTO file_access_log (session_id, file_path, tool_name, access_type, timestamp) VALUES (?, ?, ?, ?, ?)'
      ).run(sessionId, filePath, toolName, accessType, timestamp);
    } catch (e) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: 'db_write_failed', detail: (e as Error).message }));
      return;
    }

    res.writeHead(200);
    res.end(JSON.stringify({}));
  }

  /** ADR-002 Part 3: Guard hook — block dangerous bash commands. */
  private handleGuard(body: string, res: http.ServerResponse): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(body) as Record<string, unknown>;
    } catch (e) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'invalid_json', detail: (e as Error).message }));
      return;
    }

    // Extract the command from tool_input or input field
    const command = typeof parsed.tool_input === 'string'
      ? parsed.tool_input
      : typeof parsed.input === 'string'
        ? parsed.input
        : '';

    try {
      const result = this.threatDetection.detect(command);

      if (result.block) {
        const reason = result.reasons.join('; ');
        const dense = `[GUARD] BLOCKED reason="${reason}" confidence=${result.confidence.toFixed(2)}`;
        res.writeHead(403);
        res.end(JSON.stringify({
          block: true,
          reason,
          confidence: result.confidence,
          dense,
        }));
      } else {
        res.writeHead(200);
        res.end(JSON.stringify({ block: false }));
      }
    } catch {
      // Fail-open: if threat detection throws, allow the command
      res.writeHead(200);
      res.end(JSON.stringify({ block: false }));
    }
  }

  /** ADR-006 Part 6: GET /manifest?file=<path> — return plain text symbol manifest. */
  private handleManifest(url: URL, res: http.ServerResponse): void {
    if (!this.harnessDb) {
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'db_not_ready' }));
      return;
    }

    const filePath = url.searchParams.get('file') ?? '';
    if (!filePath) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'missing_file_param' }));
      return;
    }

    const manifest = this.manifestFormatter.formatManifest(filePath, this.harnessDb);
    res.setHeader('Content-Type', 'text/plain');
    res.writeHead(200);
    res.end(manifest);
  }

  private handleBody(req: http.IncomingMessage, res: http.ServerResponse, handler: (body: string) => void): void {
    const chunks: Buffer[] = [];
    let totalSize = 0;

    req.on('data', (chunk: Buffer) => {
      totalSize += chunk.length;
      if (totalSize > MAX_BODY_SIZE) {
        res.writeHead(413);
        res.end(JSON.stringify({ error: 'payload_too_large' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', () => {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'request_error' }));
    });
    req.on('end', () => {
      if (totalSize > MAX_BODY_SIZE) return; // Already responded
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

