/**
 * PID File with Advisory Flock (ADR-007 Part 5, J32).
 *
 * Manages shared sidecar instances across multiple Claude Code terminals.
 * Uses PID file with process liveness check (advisory, not flock since
 * Node.js doesn't have native flock support on all platforms).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

/** Default PID file path per ADR-007 Part 5. */
export const DEFAULT_PID_PATH = '.claude-flow/sidecar.pid';

export interface PidFlockResult {
  readonly acquired: boolean;
  readonly existingPid?: number;
  readonly existingPort?: number;
  readonly pidFilePath: string;
}

/**
 * Attempt to acquire the sidecar PID lock.
 * Returns { acquired: true } if this process should run the sidecar,
 * or { acquired: false, existingPid, existingPort } if another instance is alive.
 *
 * PID file format: "PID:PORT" (ADR-007 Part 5 risk mitigation).
 * On stale PID (process dead), the file is cleaned up automatically.
 */
export function acquirePidLock(pidFilePath: string, port?: number): PidFlockResult {
  const dir = path.dirname(pidFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (fs.existsSync(pidFilePath)) {
    const content = fs.readFileSync(pidFilePath, 'utf-8').trim();
    const { pid: existingPid, port: existingPort } = parsePidFile(content);

    if (!isNaN(existingPid) && isProcessAlive(existingPid)) {
      return { acquired: false, existingPid, existingPort, pidFilePath };
    }

    // Stale PID file — clean up
    fs.unlinkSync(pidFilePath);
  }

  // Write our PID:PORT
  const pidContent = port !== undefined ? `${process.pid}:${port}` : String(process.pid);
  fs.writeFileSync(pidFilePath, pidContent);
  return { acquired: true, pidFilePath };
}

/** Release the PID lock. */
export function releasePidLock(pidFilePath: string): void {
  try {
    const content = fs.readFileSync(pidFilePath, 'utf-8').trim();
    const { pid } = parsePidFile(content);
    // Only remove if it's our PID
    if (pid === process.pid) {
      fs.unlinkSync(pidFilePath);
    }
  } catch {
    // Already gone
  }
}

/** Parse PID file content in "PID" or "PID:PORT" format. */
function parsePidFile(content: string): { pid: number; port: number | undefined } {
  const parts = content.split(':');
  const pid = parseInt(parts[0] ?? '', 10);
  const port = parts[1] !== undefined ? parseInt(parts[1], 10) : undefined;
  return { pid, port: port !== undefined && !isNaN(port) ? port : undefined };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
