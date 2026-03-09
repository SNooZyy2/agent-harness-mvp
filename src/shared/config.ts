import { type HarnessConfig } from './types.js';

const DEFAULT_PORT = 7420;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_MAX_MEMORY_MB = 200;

export function loadConfig(overrides?: Partial<HarnessConfig>): HarnessConfig {
  return {
    port: toInt(process.env['HARNESS_PORT'], overrides?.port ?? DEFAULT_PORT),
    host: process.env['HARNESS_HOST'] ?? overrides?.host ?? DEFAULT_HOST,
    dbPath: process.env['HARNESS_DB_PATH'] ?? overrides?.dbPath ?? 'harness.db',
    researchDbPath: process.env['RESEARCH_DB_PATH'] ?? overrides?.researchDbPath ?? '',
    pidFilePath: process.env['HARNESS_PID_FILE'] ?? overrides?.pidFilePath ?? 'harness.pid',
    idleTimeoutMs: toInt(process.env['HARNESS_IDLE_TIMEOUT_MS'], overrides?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS),
    maxMemoryMb: toInt(process.env['HARNESS_MAX_MEMORY_MB'], overrides?.maxMemoryMb ?? DEFAULT_MAX_MEMORY_MB),
  };
}

function toInt(envVal: string | undefined, fallback: number): number {
  if (envVal === undefined) return fallback;
  const parsed = parseInt(envVal, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}
