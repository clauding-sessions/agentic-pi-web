// The sidebar's Fork (POST /api/sessions/:id/fork): pi copies the session into
// a new one, `pi --fork <file> --session-id <new>`, which leaves the source as
// it is, running or not, and never runs its extensions' fork hooks. The copy
// is named after the source plus a short random suffix (shared
// session-fork-name.ts); pi writes the name, over RPC, never on the command
// line. `{ cwd }` is pi's Fork of a session whose folder is gone, into
// another folder; `{ side: true }` a side chat (side.ts). See PLAN §8 E15.
import { randomBytes, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { findSessionFile, sessionsDir, type SessionCatalog, type SessionInfo } from "@pi2web/session-files";
import { fail, readJson, type App, type ServerContext } from "@pi2web/server";
import { cwdMissingBody } from "@pi2web/shared/missing-cwd";
import { forkSessionName, sessionDisplayTitle } from "@pi2web/shared/session-fork-name";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { SessionIdSchema } from "./schemas.ts";
import { createSideChat, SideChatError } from "./side.ts";

const ForkBody = z.object({
  side: z.boolean().optional(),
  name: z.string().max(1000).optional(),
  cwd: z.string().max(4096).optional(),
});

/** The list's first message for a session with no user text: no title to keep. */
const NO_USER_TEXT = "(no messages)";

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then((s) => s.isDirectory(), () => false);
}

/** A refusal the sidebar names by its code (forkFailureMessage). */
function refusal(c: Context, status: ContentfulStatusCode, code: string, error: string, extra: Record<string, unknown> = {}): Response {
  return c.json({ ...extra, error, code }, status);
}

/**
 * The copy's name: the title the sidebar shows for the source plus 4 random
 * hex digits; none when the source has neither a name nor user text (the copy
 * then takes its first real message, as pi's /clone would).
 */
export function forkName(source: SessionInfo, suffix = randomBytes(2).toString("hex")): string | undefined {
  if (!source.name && source.firstMessage === NO_USER_TEXT) return undefined;
  const title = sessionDisplayTitle(source).trim() || source.id.slice(0, 12);
  return forkSessionName(title, suffix, source.relation?.kind === "fork");
}

export function forkRoutes(app: App, ctx: ServerContext, catalog: SessionCatalog): void {
  /** pi makes the copy in `cwd` and, when given, names it; answers the copy's id and file. */
  const copy = async (sourcePath: string, cwd: string, name: string | undefined) => {
    const sessionId = randomUUID();
    const proc = await ctx.processes.open({ forkFrom: sourcePath, cwd, sessionId });
    if (name) {
      try {
        await proc.client.request({ type: "set_session_name", name }, { timeoutMs: 10_000 });
      } catch {
        ctx.log.warn(`The fork ${sessionId} keeps its source's name: pi did not take the new one.`);
      }
    }
    catalog.invalidate();
    // The page opens the copy next; its pi is running already and stops when idle.
    const row = proc.sessionFile ? await catalog.row(proc.sessionFile) : null;
    if (!row) fail(500, "The copy could not be read");
    return { sessionId, row };
  };

  app.post("/api/sessions/:id/fork", async (c) => {
    const parsedId = SessionIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) fail(400, "Invalid session id");
    const id = parsedId.data;
    const body = await readJson(c, ForkBody);
    c.header("Cache-Control", "no-store");
    const target = body.cwd?.trim();
    if (body.cwd !== undefined && (body.side || !target || !isAbsolute(target))) return refusal(c, 400, "cwd-invalid", "cwd must be an absolute path");

    const file = await findSessionFile(await sessionsDir(ctx.config), id);
    if (!file) {
      // pi writes a session with its first reply.
      if (ctx.processes.get(id)) return refusal(c, 409, "unsaved", "This session has not been saved yet. Send a message before forking it.");
      catalog.invalidate();
      return refusal(c, 404, "not_found", "Session not found");
    }
    const source = await catalog.row(file.path);
    if (!source) return refusal(c, 404, "not_found", "Session not found");
    // A copy with a subagent's or side chat's metadata would be folded into a family it is no part of.
    if (source.relation?.kind === "subagent") return refusal(c, 409, "subagent", "A subagent session cannot be forked");
    if (source.relation?.kind === "side") return refusal(c, 409, "side", "A side chat cannot be forked");
    if (source.messageCount === 0) return refusal(c, 409, "empty", "Nothing to fork: the session has no messages");

    if (body.side) {
      if (!file.cwd || !(await isDirectory(file.cwd))) return refusal(c, 409, "cwd-missing", cwdMissingBody(file.cwd).error, { reason: "cwd-missing", cwd: file.cwd });
      let sessionId: string;
      try {
        sessionId = await createSideChat(ctx, id, file.path, file.cwd, body.name);
      } catch (error) {
        if (error instanceof SideChatError) return refusal(c, 409, "side-failed", error.message);
        throw error;
      }
      catalog.invalidate();
      const made = await findSessionFile(await sessionsDir(ctx.config), sessionId);
      const row = made ? await catalog.row(made.path) : null;
      if (!row) fail(500, "The side chat could not be read");
      return c.json({ sessionId, session: { ...row, parentSessionId: id, relation: { kind: "side", parentSessionId: id } } satisfies SessionInfo });
    }
    let made;
    if (target !== undefined) {
      // Offered only where pi offers it: for a session whose own folder is gone.
      if (!(await isDirectory(target))) return refusal(c, 400, "cwd-invalid", `Directory does not exist: ${target}`);
      if (file.cwd && (await isDirectory(file.cwd))) return refusal(c, 409, "cwd-exists", `The session's folder still exists: ${file.cwd}`);
      // The copy keeps the source's name and history: it needs no name of its own.
      made = await copy(file.path, target, undefined);
    } else {
      if (!file.cwd || !(await isDirectory(file.cwd))) return refusal(c, 409, "cwd-missing", cwdMissingBody(file.cwd).error, { reason: "cwd-missing", cwd: file.cwd });
      made = await copy(file.path, file.cwd, forkName(source));
    }
    // Only the copy was read, so its origin is added here.
    const session: SessionInfo = { ...made.row, parentSessionId: id, relation: { kind: "fork", originSessionId: id } };
    return c.json({ sessionId: made.sessionId, session });
  });
}
