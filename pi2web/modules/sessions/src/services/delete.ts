// Deleting sessions: a row's Delete and a project's "Delete all sessions".
// Each named session goes with every subagent and side chat below it. pi has
// no command for this, so Pi2Web removes the files itself (PLAN §8 E12): only
// files pi's session directory lists, found by the checked header. A session
// left behind whose header names a deleted one as its parent is re-pointed at
// the nearest ancestor still there, as Pi Web did (`parentSession` is display
// metadata); one pi runs right now is left as it is, so its writes never race
// the rewrite. pi processes of deleted sessions stop, children first.
import { constants } from "node:fs";
import { lstat, open, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, isAbsolute, resolve } from "node:path";
import { findSessionFile, readSessionHeader, sessionsDir, type SessionCatalog } from "@pi2web/session-files";
import { SUBAGENT_META_TYPE } from "@pi2web/shared/subagent";
import type { ServerContext } from "@pi2web/server";
import type { UiStateStore } from "../models/ui-state-store.ts";

/** Most ids one POST /api/sessions/delete takes; the sidebar sends a bigger project in parts. */
export const MAX_SESSION_DELETE_IDS = 500;
/** A session file larger than this is not rewritten (its header link stays). */
const MAX_REWRITE_BYTES = 256 * 1024 * 1024;

export interface SessionDeleteResult {
  /** Every session removed: the named ones and the sessions below them. */
  deleted: string[];
  /** Named ids neither a file nor pi has. */
  missing: string[];
  /** Named ids kept because a session of their family runs (`keepRunning` only). */
  running: string[];
}

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

export async function deleteSessions(
  ctx: ServerContext,
  catalog: SessionCatalog,
  store: UiStateStore,
  ids: readonly string[],
  options: { keepRunning?: boolean } = {},
): Promise<SessionDeleteResult> {
  const root = resolve(await sessionsDir(ctx.config));
  const sessions = await catalog.list({ force: true });
  const pathById = new Map(sessions.map((s) => [s.id, s.path]));
  const childrenByParent = new Map<string, string[]>();
  for (const s of sessions) {
    if (s.relation?.kind === "subagent" || s.relation?.kind === "side") {
      const list = childrenByParent.get(s.relation.parentSessionId) ?? [];
      list.push(s.id);
      childrenByParent.set(s.relation.parentSessionId, list);
    }
  }

  const missing: string[] = [];
  const named: string[] = [];
  for (const id of new Set(ids)) {
    if (!pathById.has(id)) {
      // Not in the list yet (written a moment ago), or only pi holds it (no file yet).
      const found = await findSessionFile(root, id);
      if (found) pathById.set(id, found.path);
      else if (!ctx.processes.get(id)) {
        missing.push(id);
        continue;
      }
    }
    named.push(id);
  }

  const isRunning = (id: string) => {
    const proc = ctx.processes.get(id);
    return proc !== undefined && proc.busy;
  };
  const doomed: string[] = []; // children before their parent
  const doomedSet = new Set<string>();
  const running: string[] = [];
  for (const id of named) {
    if (doomedSet.has(id)) continue;
    const family: string[] = [];
    const seen = new Set<string>();
    const visit = (sessionId: string) => {
      if (seen.has(sessionId) || doomedSet.has(sessionId)) return;
      seen.add(sessionId);
      for (const child of childrenByParent.get(sessionId) ?? []) visit(child);
      family.push(sessionId);
    };
    visit(id);
    // A bulk delete the user confirmed a moment ago must not stop a run that started since.
    if (options.keepRunning && family.some(isRunning)) {
      running.push(id);
      continue;
    }
    for (const sessionId of family) {
      doomedSet.add(sessionId);
      doomed.push(sessionId);
    }
  }

  const doomedPaths = new Map<string, string>();
  for (const id of doomed) {
    const path = pathById.get(id) ?? ctx.processes.get(id)?.sessionFile;
    if (path && inside(root, resolve(path))) doomedPaths.set(id, resolve(path));
  }

  // pi first: a process still running a session would write its file again.
  for (const id of doomed) await ctx.processes.close(id);
  await reparent(root, [...doomedPaths.values()], (path) => ctx.processes.sessions().some((p) => p.sessionFile && resolve(p.sessionFile) === path));
  for (const path of doomedPaths.values()) {
    await unlink(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
  catalog.invalidate();
  try {
    await store.forget(doomed);
  } catch {
    ctx.log.warn("Could not clear the sidebar state of deleted sessions.");
  }
  return { deleted: doomed, missing, running };
}

/**
 * Sessions in the deleted ones' folders whose header names a deleted session
 * get the nearest surviving ancestor (or none). `busy(path)`: pi runs it now.
 */
async function reparent(root: string, deleted: string[], busy: (path: string) => boolean): Promise<void> {
  if (deleted.length === 0) return;
  const gone = new Set(deleted);
  const parentOf = new Map<string, string | undefined>();
  const headerParent = async (path: string) => {
    if (!parentOf.has(path)) {
      const parent = (await readSessionHeader(path).catch(() => undefined))?.parentSession;
      parentOf.set(path, typeof parent === "string" ? resolve(parent) : undefined);
    }
    return parentOf.get(path);
  };
  // Read before anything is deleted: the chain runs through the doomed files' headers.
  for (const path of deleted) await headerParent(path);
  const survivor = async (start: string | undefined) => {
    const seen = new Set<string>();
    let current = start;
    while (current && gone.has(current)) {
      if (seen.has(current)) return undefined;
      seen.add(current);
      current = await headerParent(current);
    }
    return current;
  };

  for (const dir of new Set(deleted.map((p) => dirname(p)))) {
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(dir, name);
      if (gone.has(path) || !inside(root, path) || busy(path)) continue;
      const parent = await headerParent(path);
      if (!parent || !gone.has(parent)) continue;
      const next = await survivor(parent);
      const nextId = next ? (await readSessionHeader(next).catch(() => undefined))?.id : undefined;
      await rewriteParent(path, next, nextId).catch(() => undefined);
    }
  }
}

/** Replaces the header's `parentSession` (and a subagent's metadata) atomically; a symlink or huge file is left alone. */
async function rewriteParent(path: string, parentPath: string | undefined, parentId: string | undefined): Promise<void> {
  const info = await lstat(path);
  if (!info.isFile() || info.size > MAX_REWRITE_BYTES) return;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let text: string;
  try {
    text = await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
  const lines = text.split("\n");
  const header = JSON.parse(lines[0] ?? "") as Record<string, unknown>;
  if (header.type !== "session") return;
  if (parentPath) header.parentSession = parentPath;
  else delete header.parentSession;
  lines[0] = JSON.stringify(header);
  if (parentPath && parentId) {
    for (let i = 1; i < lines.length; i++) {
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(lines[i] as string) as Record<string, unknown>;
      } catch {
        continue;
      }
      const data = entry.data;
      if (entry.type !== "custom" || entry.customType !== SUBAGENT_META_TYPE || typeof data !== "object" || data === null || Array.isArray(data)) continue;
      entry.data = { ...data, parentSessionId: parentId, parentSessionPath: parentPath };
      lines[i] = JSON.stringify(entry);
      break;
    }
  }
  // The file may have grown since it was read (another pi appended): then leave it.
  if ((await stat(path)).size !== info.size) return;
  const tmp = `${path}.${process.pid}.p2w-tmp`;
  await writeFile(tmp, lines.join("\n"), { mode: info.mode & 0o777 });
  await rename(tmp, path);
}
