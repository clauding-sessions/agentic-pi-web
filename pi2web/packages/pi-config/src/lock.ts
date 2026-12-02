// pi's file lock, as its proper-lockfile takes it: a folder `<file>.lock`
// made with mkdir, stale after 10 s. pi locks settings.json, auth.json and
// trust.json this way, so Pi2Web and a running pi (or the pi CLI) never write
// one of those files at the same time.
import { mkdir, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

const STALE_MS = 10_000;
const ATTEMPTS = 50;
const DELAY_MS = 20;

export class PiLockError extends Error {
  override name = "PiLockError";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `work` while holding the lock of `file` (`lockPath` defaults to
 * `<file>.lock`). pi waits at most 200 ms for a lock; Pi2Web waits a second,
 * so a pi that holds it briefly is not reported as an error.
 */
export async function withPiLock<T>(file: string, work: () => Promise<T>, lockPath = `${file}.lock`): Promise<T> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  let acquired = false;
  for (let attempt = 1; attempt <= ATTEMPTS && !acquired; attempt++) {
    try {
      await mkdir(lockPath);
      acquired = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new PiLockError(`${file} cannot be locked`);
      const info = await stat(lockPath).catch(() => undefined);
      // A lock left by a process that died: pi takes it over the same way.
      if (info && Date.now() - info.mtimeMs > STALE_MS) await rm(lockPath, { recursive: true, force: true });
      else await sleep(DELAY_MS);
    }
  }
  if (!acquired) throw new PiLockError(`${file} is locked by another process`);
  try {
    return await work();
  } finally {
    await rm(lockPath, { recursive: true, force: true });
  }
}
