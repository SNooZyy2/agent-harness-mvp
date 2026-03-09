/**
 * Core type definitions for the Agent Harness MVP.
 * All public interfaces live here or in co-located .types.ts files.
 */

// --- Degradation Levels (ADR-007) ---

export enum DegradationLevel {
  Level0_Dead = 0,        // Sidecar unreachable — raw Claude Code
  Level1_Fallback = 1,    // All native failed — keyword routing only
  Level2_JsFallback = 2,  // JS fallbacks active, no native
  Level3_PartialNative = 3, // Some native modules loaded
  Level4_FullNative = 4,  // All 8 @ruvector packages loaded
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

export interface RouteResponse {
  readonly model: string;
  readonly confidence: number;
  readonly reason: string;
  readonly tier: 'haiku' | 'sonnet' | 'opus';
  readonly enrichment?: Record<string, string>;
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
