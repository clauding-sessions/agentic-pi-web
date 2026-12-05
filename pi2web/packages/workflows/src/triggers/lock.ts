// The trigger lock (07 §1.1): one process per data folder runs triggers. A folder made with
// mkdir is the lock (atomic on every file system); its holder touches it every `update` ms,
// a lock untouched for `stale` ms is left over and may be taken. Same rules as the
// proper-lockfile package Pi Web used, without the dependency.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rm, stat, utimes } from "node:fs/promises";
import { dirname } from "node:path";

export class LockedError extends Error {
  readonly code = "ELOCKED";
  constructor(path: string) {
    super(`${path} is held by another process`);
    this.name = "LockedError";
  }
}

export interface LockOptions {
  stale: number;
  update: number;
  /** Someone else removed or took the lock: the holder must stop acting as owner. */
  onCompromised(error: Error): void;
}

async function mtime(path: string): Promise<number | undefined> {
  return (await stat(path).catch(() => undefined))?.mtimeMs;
}

/** Takes the lock or rejects with LockedError; resolves to the release function. */
export async function takeLock(path: string, options: LockOptions): Promise<() => Promise<void>> {
  try {
    await mkdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const seen = await mtime(path);
    if (seen !== undefined && Date.now() - seen <= options.stale) throw new LockedError(path);
    // Left over: remove it and try once more; a racing process may win, then this one is locked out.
    await rm(path, { recursive: true, force: true });
    try {
      await mkdir(path);
    } catch (retryError) {
      if ((retryError as NodeJS.ErrnoException).code === "EEXIST") throw new LockedError(path);
      throw retryError;
    }
  }
  let last = await mtime(path);
  let released = false;
  const timer = setInterval(() => {
    void (async () => {
      const current = await mtime(path);
      if (released) return;
      if (current === undefined || last === undefined || Math.abs(current - last) > 1) {
        released = true;
        clearInterval(timer);
        options.onCompromised(new Error(`${path} was removed or taken over`));
        return;
      }
      const now = new Date();
      await utimes(path, now, now).catch(() => undefined);
      last = await mtime(path);
    })();
  }, options.update);
  timer.unref?.();
  return async () => {
    if (released) return;
    released = true;
    clearInterval(timer);
    await rm(path, { recursive: true, force: true });
  };
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function lockOwner(lockPath: string): number | undefined {
  try {
    const parsed = JSON.parse(readFileSync(`${lockPath}.owner`, "utf8")) as { pid?: unknown };
    return typeof parsed.pid === "number" ? parsed.pid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The trigger lock of this process, with its owner file (`<lock>.owner`, the holder's pid). A lock
 * whose owner process is gone is taken at once instead of waiting for it to go stale.
 */
export class TriggerLock {
  /** The process that holds the lock, as far as known. */
  ownerPid: number | undefined;
  private release: (() => Promise<void>) | undefined;
  private brokeDeadLock = false;
  private readonly path: string;
  private readonly onCompromised: () => void;

  constructor(path: string, onCompromised: () => void) {
    this.path = path;
    this.onCompromised = onCompromised;
  }

  /** Takes the lock; false while another live process holds it. */
  async take(): Promise<boolean> {
    mkdirSync(dirname(this.path), { recursive: true });
    try {
      this.release = await takeLock(this.path, {
        stale: 30_000,
        update: 10_000,
        onCompromised: (error) => {
          console.error("[pi2web:workflow] the workflow lock was compromised:", error.message);
          this.release = undefined;
          this.onCompromised();
        },
      });
      writeFileSync(`${this.path}.owner`, `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`, { mode: 0o600 });
      this.ownerPid = process.pid;
      return true;
    } catch (error) {
      if ((error as { code?: string }).code !== "ELOCKED") {
        console.error("[pi2web:workflow] could not take the workflow lock:", error instanceof Error ? error.message : error);
      }
      this.ownerPid = lockOwner(this.path);
      // The owner was killed (kill -9, a crash): its lock is not stale yet, but nobody holds it.
      // Same host only, which the agent dir is (one container, one machine).
      if (this.ownerPid !== undefined && this.ownerPid !== process.pid && !processAlive(this.ownerPid) && !this.brokeDeadLock) {
        console.warn(`[pi2web:workflow] the trigger lock of process ${this.ownerPid} is left over: taking it`);
        this.brokeDeadLock = true;
        rmSync(this.path, { recursive: true, force: true });
        rmSync(`${this.path}.owner`, { force: true });
        try {
          return await this.take();
        } finally {
          this.brokeDeadLock = false;
        }
      }
      return false;
    }
  }

  /** Releases the lock if this process holds it. */
  async free(): Promise<void> {
    if (!this.release) return;
    try {
      await this.release();
    } catch {
      // already released
    }
    this.release = undefined;
    rmSync(`${this.path}.owner`, { force: true });
  }
}
