// "Allow in this session" (T7.4/3): the calls the user allowed for the rest of
// a chat session, kept across restarts in Pi2Web's state directory, never in
// the session file (pi reads that, and a copy of the session would inherit
// it). One file per session; each call is stored as the SHA-256 of its tool
// and its command or path, so the file names no command, and only exactly
// that call is allowed again. A file that cannot be read allows nothing: the
// calls are asked about again, never let through.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

const DIR = "session-permissions";
const MAX_ALLOWED = 500;
const MAX_BYTES = 64 * 1024;
/** Sessions kept in memory; others are read again when asked about. */
const MAX_CACHED = 200;
const SESSION_ID = /^[\w-]{1,128}$/;
const FileSchema = z.object({ version: z.literal(1), allowed: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(MAX_ALLOWED) });

/** What a call is remembered by: its tool and its command or path, hashed. */
export function callKey(toolName: string, subject: string | undefined): string {
  return createHash("sha256").update(`${toolName}\n${subject ?? ""}`).digest("hex");
}

export class SessionAllowances {
  readonly dir: string;
  private readonly cached = new Map<string, Promise<Set<string>>>();
  private writing: Promise<unknown> = Promise.resolve();

  constructor(stateDir: string) {
    this.dir = join(stateDir, DIR);
  }

  async has(sessionId: string, key: string): Promise<boolean> {
    return SESSION_ID.test(sessionId) && (await this.load(sessionId)).has(key);
  }

  /** Remembers the call for the session (at most 500); the file is replaced atomically (0600). */
  async add(sessionId: string, key: string): Promise<void> {
    if (!SESSION_ID.test(sessionId)) return;
    const allowed = await this.load(sessionId);
    if (allowed.has(key) || allowed.size >= MAX_ALLOWED) return;
    allowed.add(key);
    const text = `${JSON.stringify({ version: 1, allowed: [...allowed] })}\n`;
    const run = this.writing.then(() => this.write(sessionId, text));
    this.writing = run.catch(() => undefined);
    await run;
  }

  /** Removes the files of sessions that no longer exist; answers how many. */
  async prune(exists: (sessionId: string) => boolean): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      const id = name.endsWith(".json") ? name.slice(0, -".json".length) : undefined;
      if (id === undefined || !SESSION_ID.test(id) || exists(id)) continue;
      this.cached.delete(id);
      await unlink(join(this.dir, name)).then(() => removed++, () => undefined);
    }
    return removed;
  }

  private load(sessionId: string): Promise<Set<string>> {
    let loaded = this.cached.get(sessionId);
    if (loaded) {
      // Most recently used last, so the oldest goes first.
      this.cached.delete(sessionId);
    } else {
      loaded = this.read(sessionId);
      if (this.cached.size >= MAX_CACHED) this.cached.delete(this.cached.keys().next().value ?? "");
    }
    this.cached.set(sessionId, loaded);
    return loaded;
  }

  private async read(sessionId: string): Promise<Set<string>> {
    try {
      const handle = await open(join(this.dir, `${sessionId}.json`), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > MAX_BYTES) return new Set();
        const parsed = FileSchema.safeParse(JSON.parse(await handle.readFile("utf8")));
        return new Set(parsed.success ? parsed.data.allowed : []);
      } finally {
        await handle.close();
      }
    } catch {
      // Missing, a link, or not JSON: nothing allowed.
      return new Set();
    }
  }

  private async write(sessionId: string, text: string): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const path = join(this.dir, `${sessionId}.json`);
    const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(temp, text, { mode: 0o600, flag: "wx" });
      await rename(temp, path);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }
}
