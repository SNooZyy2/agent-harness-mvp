import * as fs from 'node:fs';

interface PidFileContent {
  readonly pid: number;
  readonly port: number;
}

interface AcquireResult {
  readonly acquired: boolean;
  readonly existingPort?: number;
}

/**
 * PidFileManager — advisory flock for shared sidecar (ADR-007 Part 7).
 *
 * Single sidecar per project. Second instance detects existing sidecar
 * and connects to it. Stale PID files (dead process) are cleaned up.
 */
export class PidFileManager {
  private readonly pidPath: string;

  constructor(pidPath: string) {
    this.pidPath = pidPath;
  }

  acquire(port: number): AcquireResult {
    let fd: number | undefined;
    try {
      // O_CREAT | O_EXCL: atomic create — fails if file already exists
      fd = fs.openSync(this.pidPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY);
      const content: PidFileContent = { pid: process.pid, port };
      fs.writeSync(fd, JSON.stringify(content));
      return { acquired: true };
    } catch {
      // File exists — check if the existing process is alive
      if (fd !== undefined) fs.closeSync(fd);
      const existing = this.readPidFile();
      if (existing && isProcessAlive(existing.pid)) {
        return { acquired: false, existingPort: existing.port };
      }
      // Stale PID file — remove and retry atomically
      try { fs.unlinkSync(this.pidPath); } catch { /* already gone */ }
      try {
        fd = fs.openSync(this.pidPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY);
        const content: PidFileContent = { pid: process.pid, port };
        fs.writeSync(fd, JSON.stringify(content));
        return { acquired: true };
      } catch {
        // Another process claimed it between our unlink and open
        const other = this.readPidFile();
        return { acquired: false, existingPort: other?.port };
      }
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { /* already closed */ }
      }
    }
  }

  release(): void {
    try {
      fs.unlinkSync(this.pidPath);
    } catch {
      // Already gone
    }
  }

  getExistingPort(): number | null {
    const content = this.readPidFile();
    return content?.port ?? null;
  }

  private readPidFile(): PidFileContent | null {
    try {
      const raw = fs.readFileSync(this.pidPath, 'utf-8');
      return JSON.parse(raw) as PidFileContent;
    } catch {
      return null;
    }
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
