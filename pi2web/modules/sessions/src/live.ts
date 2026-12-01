// A session's entries and leaf as the routes read them. The file is the
// source; while pi runs the session, the entries it holds but has not written
// yet (and the leaf it moved to) come from pi itself: `get_entries` since the
// file's last entry, so only the difference crosses the pipe.
import { existsSync } from "node:fs";
import { findSessionFile, readSessionCached, sessionsDir, type SessionContents, type SessionEntry } from "@pi2web/session-files";
import type { ServerContext, SessionProcess } from "@pi2web/server";

export interface LiveSession {
  id: string;
  /** The session file; "" while pi has not written it. */
  path: string;
  contents: SessionContents;
  /** pi runs this session now. */
  live: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The session `id`, or undefined when neither a file nor a running pi has it. */
export async function readLiveSession(ctx: ServerContext, id: string): Promise<LiveSession | undefined> {
  const proc = ctx.processes.get(id);
  const path = proc?.sessionFile && existsSync(proc.sessionFile) ? proc.sessionFile : (await findSessionFile(await sessionsDir(ctx.config), id))?.path;
  if (!path && !proc) return undefined;
  const contents: SessionContents = path ? await readSessionCached(path) : { header: { id, cwd: proc?.cwd }, entries: [], leafId: null, name: undefined };
  if (!proc) return { id, path: path ?? "", contents, live: false };
  return { id, path: path ?? "", contents: await withPiState(proc, contents), live: true };
}

/** The file's contents plus what pi holds beyond them; the file alone when pi cannot answer. */
async function withPiState(proc: SessionProcess, contents: SessionContents): Promise<SessionContents> {
  const last = contents.entries.at(-1)?.id;
  const ask = (since?: string) => proc.client.request({ type: "get_entries", ...(since ? { since } : {}) }, { timeoutMs: 10_000 });
  let data: unknown;
  let appended = Boolean(last);
  try {
    data = await ask(last);
  } catch {
    // pi does not know the file's last entry (another process wrote it): ask for everything.
    appended = false;
    data = await ask().catch(() => undefined);
  }
  if (!isRecord(data) || !Array.isArray(data.entries)) return contents;
  const fresh = (data.entries as unknown[]).filter((e): e is SessionEntry => isRecord(e) && typeof e.type === "string" && typeof e.id === "string");
  const entries = appended ? [...contents.entries, ...fresh] : fresh;
  let name = contents.name;
  for (const entry of appended ? fresh : entries) {
    if (entry.type === "session_info") name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : undefined;
  }
  const leafId = typeof data.leafId === "string" || data.leafId === null ? data.leafId : (entries.at(-1)?.id ?? null);
  return { header: contents.header, entries, leafId, name };
}
