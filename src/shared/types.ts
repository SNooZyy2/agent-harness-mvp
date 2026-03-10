/**
 * Core type definitions for the Agent Harness MVP.
 * All public interfaces live here or in co-located .types.ts files.
 */

// --- Degradation Levels (ADR-007 Part 1) ---

export enum DegradationLevel {
  Bypass = 0,    // Level 0: Sidecar dead — raw Claude Code
  Minimal = 1,   // Level 1: Hardcoded routes + file-path context
  Static = 2,    // Level 2: Hardcoded routes + SymbolIndex
  Learning = 3,  // Level 3: Router + SymbolIndex (SONA down)
  Full = 4,      // Level 4: SONA + Router + SymbolIndex + Sidecar
}

// ADR-007 Part 1: ComponentHealth interface for level computation
export interface ComponentHealth {
  readonly sona: 'up' | 'degraded' | 'down';
  readonly router: 'up' | 'degraded' | 'down';
  readonly symbolIndex: 'up' | 'degraded' | 'down';
  readonly routingAccuracy: number;
  readonly embeddingsValid: boolean;
}

// --- Sidecar State ---

export type SidecarState = 'starting' | 'running' | 'sleeping' | 'stopping';

export interface HealthStatus {
  readonly state: SidecarState;
  readonly level: DegradationLevel;
  readonly uptime: number;
  readonly memoryMb: number;
  readonly nativeModules: ReadonlyArray<string>;
  readonly missingModules: ReadonlyArray<string>;
}

// --- Routing (ADR-004) ---

export interface RouteRequest {
  readonly taskDescription: string;
  readonly sessionId?: number;
  readonly agentType?: string;
  readonly taskCategory?: string;
}

/** ADR-004 D12: Structured enrichment section with priority-ordered drop semantics. */
export interface EnrichmentSection {
  readonly priority: number;
  readonly tag: string;       // e.g., '[SYMBOLS]', '[ROUTING]', '[SESSION]'
  readonly content: string;
  readonly tokens: number;    // estimated token count
}

export interface RouteResponse {
  readonly model: string;
  readonly confidence: number;
  readonly reason: string;
  readonly tier: 'haiku' | 'sonnet' | 'opus';
  readonly enrichment?: readonly EnrichmentSection[];
  readonly totalTokens?: number;
  readonly droppedPriorities?: readonly number[];
}

// --- Learning (ADR-003) ---

export interface LearnRequest {
  readonly sessionId: number;
  readonly taskDescription: string;
  readonly model: string;
  readonly outcome: 'success' | 'failure' | 'partial' | 'escalated';
  readonly recommendedModel?: string;
  readonly routeConfidence?: number;
  readonly routeBasis?: string;
  readonly taskCategory?: string;
  readonly findingsCount?: number;
  readonly linesAnalyzed?: number;
  readonly totalLines?: number;
  readonly hasHighSeverity?: boolean;
  readonly durationMs?: number;
  readonly isShadow?: boolean;
  readonly eventId?: string;
}

export interface LearnResponse {
  readonly trajectoryId: number;
  readonly quality: number;
  readonly divergence: boolean;
}

// --- Result type for expected failures ---

export type Result<T, E = Error> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

// --- SONA Engine (ADR-003) ---

/** Canonical interface for SONA engine interactions. All consumers import from here. */
export interface SonaEngineLike {
  beginTrajectory(activations: number[]): number;
  endTrajectory(trajId: number, quality: number): void;
  addStep?(trajId: number, step: { context: string; action: string; quality: number }): void;
  tick(): void;
  forceLearn(): void;
  /** Flush instant loop state (ADR-003 shutdown step 2). Optional — not all implementations support it. */
  flush?(): void;
  getStats(): string;
  getPatterns(): LearnedPattern[];
  isEnabled(): boolean;
}

/** A pattern extracted by SONA's K-means++ clustering. */
export interface LearnedPattern {
  readonly patternId: number;
  readonly centroid: Float32Array;
  readonly confidence: number;
  readonly successCount: number;
  readonly label: string;
}

// --- Native Accelerator ---

export interface NativeCapability {
  readonly name: string;
  readonly available: boolean;
  readonly native: boolean;
  readonly module?: unknown;
}

export interface RouterCapability {
  query(embedding: Float32Array, topK?: number): Promise<Array<{ id: string; score: number }>>;
  addVector(id: string, embedding: Float32Array): Promise<void>;
  save(): Promise<void>;
  load(): Promise<void>;
}

export interface EwcCapability {
  constrain(gradients: Float32Array): Float32Array;
  consolidate(patterns: ReadonlyArray<Float32Array>): void;
}

// --- Config ---

export interface HarnessConfig {
  readonly port: number;
  readonly host: string;
  readonly dbPath: string;
  readonly researchDbPath: string;
  readonly pidFilePath: string;
  readonly idleTimeoutMs: number;
  readonly maxMemoryMb: number;
}

// --- Database ---

export interface HarnessDb {
  readonly db: import('better-sqlite3').Database;
  close(): void;
  getTrajectoryCount(): number;
  getPatternCount(): number;
}
