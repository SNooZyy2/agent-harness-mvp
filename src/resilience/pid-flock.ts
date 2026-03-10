/**
 * PID File with Advisory Flock (ADR-007 Part 5, J32).
 *
 * Manages shared sidecar instances across multiple Claude Code terminals.
 * Uses PID file with process liveness check (advisory, not flock since
 * Node.js doesn't have native flock support on all platforms).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

export interface PidFlockResult {
  readonly acquired: boolean;
  readonly existingPid?: number;
  readonly pidFilePath: string;
}

/**
 * Attempt to acquire the sidecar PID lock.
 * Returns { acquired: true } if this process should run the sidecar,
 * or { acquired: false, existingPid } if another instance is alive.
 */
export function acquirePidLock(pidFilePath: string): PidFlockResult {
  const dir = path.dirname(pidFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (fs.existsSync(pidFilePath)) {
    const content = fs.readFileSync(pidFilePath, 'utf-8').trim();
    const existingPid = parseInt(content, 10);

    if (!isNaN(existingPid) && isProcessAlive(existingPid)) {
      return { acquired: false, existingPid, pidFilePath };
    }

    // Stale PID file — clean up
    fs.unlinkSync(pidFilePath);
  }

  // Write our PID
  fs.writeFileSync(pidFilePath, String(process.pid));
  return { acquired: true, pidFilePath };
}

/** Release the PID lock. */
export function releasePidLock(pidFilePath: string): void {
  try {
    const content = fs.readFileSync(pidFilePath, 'utf-8').trim();
    const pid = parseInt(content, 10);
    // Only remove if it's our PID
    if (pid === process.pid) {
      fs.unlinkSync(pidFilePath);
    }
  } catch {
    // Already gone
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
