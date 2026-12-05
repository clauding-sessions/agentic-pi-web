// The sidebar's pins, archive, project order, project names and read times
// (`@pi2web/shared/ui-state` has the rules) in `session-ui-state.json` in
// Pi2Web's state directory, never beside pi's files. It holds what the user
// chose, so unlike the list index it is never rebuilt: writes are serialized,
// locked against another Pi2Web on the same directory, replaced atomically, and
// a file that cannot be parsed is set aside, never overwritten.
import { constants } from "node:fs";
import { mkdir, open, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { applySessionUiStateRequest } from "@pi2web/shared/ui-state-apply";
import {
  emptySessionUiState,
  normalizeSessionUiState,
  SESSION_UI_STATE_VERSION,
  type SessionUiState,
  type SessionUiStateRequest,
} from "@pi2web/shared/ui-state";

const MAX_BYTES = 4 * 1024 * 1024;
// `__proto__` is never copied: assigning it would set the object's prototype instead.
const KNOWN_KEYS = new Set(["version", "revision", "sessions", "projects", "projectOrder", "projectNames", "readAt", "__proto__"]);
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 3_000;

/** Another process held the file's lock for longer than we wait. */
export class UiStateLockedError extends Error {
  override name = "UiStateLockedError";
}

interface Logger {
  warn(message: string): void;
}

type Parsed = { ok: true; state: SessionUiState; raw: Record<string, unknown> } | { ok: false };

function parse(text: string): Parsed {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const state = normalizeSessionUiState(raw);
  return state ? { ok: true, state, raw: raw as Record<string, unknown> } : { ok: false };
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** The file's text; undefined when it is missing. A symlink, a non-file or a file over the bound throws. */
async function readText(path: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return undefined;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("not a regular file");
    if (info.size > MAX_BYTES) throw new Error("too large");
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

export class UiStateStore {
  readonly path: string;
  private readonly log: Logger;
  private cached: { mtimeMs: number; size: number; ino: number; state: SessionUiState } | undefined;
  /** The highest revision seen, so a reset after a corrupt or removed file still moves forward. */
  private highest = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(stateDir: string, log: Logger) {
    this.path = join(stateDir, "session-ui-state.json");
    this.log = log;
  }

  /** Never throws: missing, unreadable or corrupt reads as empty (and nothing is rewritten on read). */
  async read(): Promise<SessionUiState> {
    try {
      return structuredClone(await this.load());
    } catch {
      this.log.warn("The sidebar state could not be read; it reads as empty.");
      return emptySessionUiState();
    }
  }

  /** Cheap enough for the running poll: one stat while the file is unchanged. Null on an unexpected error. */
  async revision(): Promise<number | null> {
    try {
      return (await this.load()).revision;
    } catch {
      return null;
    }
  }

  update(request: SessionUiStateRequest): Promise<SessionUiState> {
    return this.edit((state) => applySessionUiStateRequest(state, request, Date.now()));
  }

  /** Removes those sessions' flags and read times; no write when none of them has any. */
  async forget(ids: Iterable<string>): Promise<void> {
    const wanted = [...new Set(ids)];
    const has = (state: SessionUiState) => wanted.some((id) => Object.hasOwn(state.sessions, id) || (state.readAt !== undefined && Object.hasOwn(state.readAt, id)));
    if (wanted.length === 0 || !has(await this.load())) return;
    await this.edit((state) => {
      if (!has(state)) return { state, changed: false };
      const sessions = { ...state.sessions };
      const readAt = { ...state.readAt };
      for (const id of wanted) {
        Reflect.deleteProperty(sessions, id);
        Reflect.deleteProperty(readAt, id);
      }
      const next: SessionUiState = { ...state, sessions };
      if (Object.keys(readAt).length > 0) next.readAt = readAt;
      else delete next.readAt;
      return { state: next, changed: true };
    });
  }

  private note(revision: number): void {
    if (revision > this.highest) this.highest = revision;
  }

  private async load(): Promise<SessionUiState> {
    let info;
    try {
      info = await stat(this.path);
    } catch (error) {
      if (code(error) === "ENOENT" || code(error) === "ENOTDIR") {
        this.cached = undefined;
        return emptySessionUiState();
      }
      throw error;
    }
    const c = this.cached;
    // An atomic replace gives the file a new inode, so a write within the mtime's granularity is still seen.
    if (c && c.mtimeMs === info.mtimeMs && c.size === info.size && c.ino === info.ino) return c.state;
    const text = await readText(this.path);
    const parsed = text === undefined ? undefined : parse(text);
    let state = emptySessionUiState();
    if (parsed?.ok) {
      state = parsed.state;
      this.note(state.revision);
    } else if (parsed) {
      this.log.warn("The sidebar state file is not valid; it reads as empty until the next change sets it aside.");
    }
    this.cached = { mtimeMs: info.mtimeMs, size: info.size, ino: info.ino, state };
    return state;
  }

  /** Reads under the lock, applies `change`, and replaces the file when it changed something. */
  private edit(change: (state: SessionUiState) => { state: SessionUiState; changed: boolean }): Promise<SessionUiState> {
    const run = this.queue.then(() => this.locked(change));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async locked(change: (state: SessionUiState) => { state: SessionUiState; changed: boolean }): Promise<SessionUiState> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const release = await this.lock();
    try {
      const text = await readText(this.path);
      const extras: Record<string, unknown> = {};
      let state: SessionUiState;
      let reset = false;
      if (text === undefined) {
        // A removed file starts over, but its revision keeps counting so clients notice.
        state = { ...emptySessionUiState(), revision: this.highest };
      } else {
        const parsed = parse(text);
        if (parsed.ok) {
          state = parsed.state;
          // Unknown top-level fields of a valid file are kept for a newer build.
          for (const [key, value] of Object.entries(parsed.raw)) if (!KNOWN_KEYS.has(key)) extras[key] = value;
        } else {
          await this.setAside();
          state = { ...emptySessionUiState(), revision: this.highest + 1 };
          reset = true;
        }
      }
      const result = change(state);
      if (!result.changed && !reset) return structuredClone(state);
      const next: SessionUiState = { ...result.state, version: SESSION_UI_STATE_VERSION, revision: state.revision + (result.changed ? 1 : 0) };
      const document = {
        version: next.version,
        revision: next.revision,
        sessions: next.sessions,
        projects: next.projects,
        ...(next.projectOrder?.length ? { projectOrder: next.projectOrder } : {}),
        ...(next.projectNames && Object.keys(next.projectNames).length > 0 ? { projectNames: next.projectNames } : {}),
        ...(next.readAt && Object.keys(next.readAt).length > 0 ? { readAt: next.readAt } : {}),
        ...extras,
      };
      const tmp = `${this.path}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, this.path);
      this.note(next.revision);
      this.cached = undefined;
      return structuredClone(next);
    } finally {
      await release();
    }
  }

  private async setAside(): Promise<void> {
    const backup = `${this.path}.corrupt-${Date.now()}`;
    try {
      await rename(this.path, backup);
      this.log.warn(`The sidebar state file could not be parsed; moved it to ${backup}.`);
    } catch {
      this.log.warn("The sidebar state file could not be parsed or moved aside; starting from an empty state.");
    }
  }

  /** A lock file created exclusively; one older than LOCK_STALE_MS was left by a process that died. */
  private async lock(): Promise<() => Promise<void>> {
    const lockPath = `${this.path}.lock`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (let delay = 25; ; delay = Math.min(delay * 2, 500)) {
      try {
        await (await open(lockPath, "wx", 0o600)).close();
        return () => unlink(lockPath).catch(() => undefined);
      } catch (error) {
        if (code(error) !== "EEXIST") throw error;
      }
      const held = await stat(lockPath).catch(() => undefined);
      if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) {
        await unlink(lockPath).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) throw new UiStateLockedError("Another process holds the sidebar state lock.");
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}
