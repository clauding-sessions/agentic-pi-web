// What the file routes share: the allowed folders, the session lookup for
// files a transcript mentions, and the path a `/api/files/<path>` URL names.
import { stat } from "node:fs/promises";
import type { Context } from "hono";
import { FileError, FileRoots, isFilePathReferencedByEntries } from "@pi2web/files";
import { findSessionFile, readSessionCached, sessionsDir, sharedCatalog } from "@pi2web/session-files";
import { fail, jsonError, type ServerContext } from "@pi2web/server";

/** A session file larger than this is not searched for a mention (E5's bound). */
const MAX_REFERENCE_SESSION_BYTES = 64 * 1024 * 1024;
const PREFIX = "/api/files";

/** The allowed folders: every session's folder and project root, and the running ones' (S7). */
export function createRoots(ctx: ServerContext): FileRoots {
  const catalog = sharedCatalog(ctx);
  return new FileRoots(async () => {
    const roots: string[] = [];
    for (const session of await catalog.list({ allowStale: true })) {
      if (session.cwd) roots.push(session.cwd);
      // The project root (shared by its worktrees) is browsable too: the picker lists it.
      if (session.projectRoot) roots.push(session.projectRoot);
    }
    // A new session pi has not written yet.
    for (const proc of ctx.processes.sessions()) roots.push(proc.cwd);
    return roots;
  });
}

/** Whether session `sessionId` mentions `filePath` where it may authorize it (packages/files). */
export function sessionReferenceCheck(ctx: ServerContext, sessionId: string | undefined): ((filePath: string) => Promise<boolean>) | undefined {
  if (!sessionId) return undefined;
  return async (filePath) => {
    try {
      const found = await findSessionFile(await sessionsDir(ctx.config), sessionId);
      if (!found || (await stat(found.path)).size > MAX_REFERENCE_SESSION_BYTES) return false;
      return isFilePathReferencedByEntries(filePath, (await readSessionCached(found.path)).entries);
    } catch {
      return false;
    }
  };
}

/**
 * The absolute path a request names. Each URL segment is decoded on its own,
 * so an encoded slash stays inside its segment and a `..` in it is still
 * seen (and refused) by the access check.
 */
export function requestFilePath(url: string): string {
  const { pathname } = new URL(url);
  const rest = pathname.slice(PREFIX.length).replace(/^\/+/, "");
  try {
    return "/" + rest.split("/").filter(Boolean).map(decodeURIComponent).join("/");
  } catch {
    fail(400, "Invalid path");
  }
}

/** A refusal from the files package becomes its JSON answer; anything else goes to the central handler. */
export async function answerFileErrors(c: Context, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof FileError) return jsonError(c, error.status, error.message);
    throw error;
  }
}
