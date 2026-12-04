// The trigger lock (07 §1.1): one process per data folder runs triggers. A folder made with
// mkdir is the lock (atomic on every file system); its holder touches it every `update` ms,
// a lock untouched for `stale` ms is left over and may be taken. Same rules as the
// proper-lockfile package Pi Web used, without the dependency.

import { mkdir, rm, stat, utimes } from "node:fs/promises";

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
