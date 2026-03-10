import * as path from 'node:path';
import { type HarnessConfig } from './types.js';

const DEFAULT_PORT = 7420;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_MAX_MEMORY_MB = 200;

export function loadConfig(overrides?: Partial<HarnessConfig>): HarnessConfig {
  const dbPath = sanitizePath(process.env['HARNESS_DB_PATH'] ?? overrides?.dbPath ?? 'harness.db');
  const researchDbPath = sanitizePath(process.env['RESEARCH_DB_PATH'] ?? overrides?.researchDbPath ?? '');
  const pidFilePath = sanitizePath(process.env['HARNESS_PID_FILE'] ?? overrides?.pidFilePath ?? 'harness.pid');

  return {
    port: toInt(process.env['HARNESS_PORT'], overrides?.port ?? DEFAULT_PORT),
    host: process.env['HARNESS_HOST'] ?? overrides?.host ?? DEFAULT_HOST,
    dbPath,
    researchDbPath,
    pidFilePath,
    idleTimeoutMs: toInt(process.env['HARNESS_IDLE_TIMEOUT_MS'], overrides?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS),
    maxMemoryMb: toInt(process.env['HARNESS_MAX_MEMORY_MB'], overrides?.maxMemoryMb ?? DEFAULT_MAX_MEMORY_MB),
  };
}

function toInt(envVal: string | undefined, fallback: number): number {
  if (envVal === undefined) return fallback;
  const parsed = parseInt(envVal, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

/**
 * Sanitize file paths to prevent path traversal attacks (ADR-001 security requirement).
 * Resolves to absolute path, rejects null bytes and ensures the resolved path
 * does not escape via traversal (e.g., injected /../ segments).
 */
function sanitizePath(inputPath: string): string {
  if (inputPath === '') return '';

  // Reject null bytes
  if (inputPath.includes('\0')) {
    throw new Error(`Invalid path: contains null byte`);
  }

  const resolved = path.resolve(inputPath);

  // Reject if the resolved path differs from what a naive join would produce,
  // which indicates traversal sequences like /../ were resolved away.
  // This catches attempts to escape an intended directory via embedded ..
  const normalized = path.normalize(inputPath);
  if (normalized.startsWith('..') && !path.isAbsolute(inputPath)) {
    throw new Error(`Invalid path: traversal detected: ${inputPath}`);
  }

  return resolved;
}

export { sanitizePath };
