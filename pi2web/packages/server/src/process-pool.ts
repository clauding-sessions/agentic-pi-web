// The workflow pool (T9.3/6): the pi processes of workflow agent nodes have a
// limit of their own (Workflows › Settings), apart from the chats'
// P2W_MAX_PROCESSES. They neither count against the chats' limit nor are
// stopped to make room for a chat. A start over the pool's limit first stops
// an idle agent session (one kept open after its run), else waits for a place
// until its deadline instead of failing.
import { ProcessError } from "./process-errors.ts";

/** How long a start may wait for a place, and what cancels the wait. */
export interface PoolWait {
  /** Epoch ms. */
  until: number;
  signal?: AbortSignal;
}

/** No place became free before the deadline. */
export class PoolWaitTimeout extends ProcessError {
  override name = "PoolWaitTimeout";
}

/** A waiter checks the limit at least this often: a raised limit frees places without a release. */
const RECHECK_MS = 1_000;

export class ProcessPool {
  #limit: () => number = () => Number.POSITIVE_INFINITY;
  /** Sessions holding a place: starting or running. */
  readonly #members = new Set<string>();
  /** Sessions waiting for a place. */
  readonly #waiting = new Set<string>();
  readonly #waiters = new Set<() => void>();

  /** Read at every check, so a changed setting applies to the next start and to the waiting ones. */
  setLimit(limit: () => number): void {
    this.#limit = limit;
  }

  /** Whether the session is the pool's: holding a place or waiting for one. */
  has(sessionId: string): boolean {
    return this.#members.has(sessionId) || this.#waiting.has(sessionId);
  }

  get size(): number {
    return this.#members.size;
  }

  /**
   * Takes a place for `sessionId` (one that holds a place keeps it), waiting while the pool is full.
   * `makeRoom` stops an idle member and says whether it did; its place frees once the process ended.
   */
  async take(sessionId: string, wait: PoolWait, makeRoom?: () => Promise<boolean>): Promise<void> {
    this.#waiting.add(sessionId);
    try {
      await this.#wait(sessionId, wait, makeRoom);
      this.#members.add(sessionId);
    } finally {
      this.#waiting.delete(sessionId);
    }
  }

  async #wait(sessionId: string, wait: PoolWait, makeRoom?: () => Promise<boolean>): Promise<void> {
    while (!this.#members.has(sessionId) && this.#members.size >= this.#limit()) {
      if (wait.signal?.aborted) throw new ProcessError("The start was canceled.", 409);
      const left = wait.until - Date.now();
      if (left <= 0) throw new PoolWaitTimeout("No workflow process became free in time (Workflows › Settings › Agent processes).");
      if (makeRoom && (await makeRoom())) continue;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.#waiters.delete(done);
          wait.signal?.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, Math.min(left, RECHECK_MS));
        this.#waiters.add(done);
        wait.signal?.addEventListener("abort", done, { once: true });
      });
    }
  }

  /** The session's process ended (or never started): its place goes to a waiting start. */
  release(sessionId: string): void {
    if (!this.#members.delete(sessionId)) return;
    for (const wake of [...this.#waiters]) wake();
  }
}
