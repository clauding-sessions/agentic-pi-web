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
import { ServiceError, type ServerContext } from "@pi2web/server";
import { findSessionFile, sessionsDir, type SessionCatalog, type SessionInfo } from "@pi2web/session-files";
import { cwdMissingBody } from "@pi2web/shared/missing-cwd";
import { forkSessionName, sessionDisplayTitle } from "@pi2web/shared/session-fork-name";
import { createSideChat, SideChatError } from "./side.ts";

/** The list's first message for a session with no user text: no title to keep. */
const NO_USER_TEXT = "(no messages)";

export interface ForkRequest {
  /** A side chat of the session instead of a fork. */
  side?: boolean | undefined;
  /** The side chat's name. */
  name?: string | undefined;
  /** A fork into this folder, for a session whose own folder is gone. */
  cwd?: string | undefined;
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

export class SessionForkService {
  readonly #ctx: ServerContext;
  readonly #catalog: SessionCatalog;

  constructor(ctx: ServerContext, catalog: SessionCatalog) {
    this.#ctx = ctx;
    this.#catalog = catalog;
  }

  /** A fork or side chat of session `id`; answers the copy's id and its row for the list. Refusals carry the `code` the sidebar names. */
  async fork(id: string, request: ForkRequest): Promise<{ sessionId: string; session: SessionInfo }> {
    const ctx = this.#ctx;
    const target = request.cwd?.trim();
    if (request.cwd !== undefined && (request.side || !target || !isAbsolute(target))) throw refusal("invalid", "cwd-invalid", "cwd must be an absolute path");

    const file = await findSessionFile(await sessionsDir(ctx.config), id);
    if (!file) {
      // pi writes a session with its first reply.
      if (ctx.processes.get(id)) throw refusal("conflict", "unsaved", "This session has not been saved yet. Send a message before forking it.");
      this.#catalog.invalidate();
      throw refusal("not_found", "not_found", "Session not found");
    }
    const source = await this.#catalog.row(file.path);
    if (!source) throw refusal("not_found", "not_found", "Session not found");
    // A copy with a subagent's or side chat's metadata would be folded into a family it is no part of.
    if (source.relation?.kind === "subagent") throw refusal("conflict", "subagent", "A subagent session cannot be forked");
    if (source.relation?.kind === "side") throw refusal("conflict", "side", "A side chat cannot be forked");
    if (source.messageCount === 0) throw refusal("conflict", "empty", "Nothing to fork: the session has no messages");

    if (request.side) {
      await requireFolder(file.cwd);
      return this.#sideChat(id, file.path, file.cwd, request.name);
    }
    let made;
    if (target !== undefined) {
      // Offered only where pi offers it: for a session whose own folder is gone.
      if (!(await isDirectory(target))) throw refusal("invalid", "cwd-invalid", `Directory does not exist: ${target}`);
      if (file.cwd && (await isDirectory(file.cwd))) throw refusal("conflict", "cwd-exists", `The session's folder still exists: ${file.cwd}`);
      // The copy keeps the source's name and history: it needs no name of its own.
      made = await this.#copy(file.path, target, undefined);
    } else {
      await requireFolder(file.cwd);
      made = await this.#copy(file.path, file.cwd, forkName(source));
    }
    // Only the copy was read, so its origin is added here.
    return { sessionId: made.sessionId, session: { ...made.row, parentSessionId: id, relation: { kind: "fork", originSessionId: id } } };
  }

  async #sideChat(id: string, sourcePath: string, cwd: string, name: string | undefined) {
    let sessionId: string;
    try {
      sessionId = await createSideChat(this.#ctx, id, sourcePath, cwd, name);
    } catch (error) {
      if (error instanceof SideChatError) throw refusal("conflict", "side-failed", error.message);
      throw error;
    }
    this.#catalog.invalidate();
    const made = await findSessionFile(await sessionsDir(this.#ctx.config), sessionId);
    const row = made ? await this.#catalog.row(made.path) : null;
    if (!row) throw new ServiceError("failed", "The side chat could not be read");
    return { sessionId, session: { ...row, parentSessionId: id, relation: { kind: "side", parentSessionId: id } } satisfies SessionInfo };
  }

  /** pi makes the copy in `cwd` and, when given, names it; answers the copy's id and row. */
  async #copy(sourcePath: string, cwd: string, name: string | undefined) {
    const sessionId = randomUUID();
    const proc = await this.#ctx.processes.open({ forkFrom: sourcePath, cwd, sessionId });
    if (name) {
      try {
        await proc.client.request({ type: "set_session_name", name }, { timeoutMs: 10_000 });
      } catch {
        this.#ctx.log.warn(`The fork ${sessionId} keeps its source's name: pi did not take the new one.`);
      }
    }
    this.#catalog.invalidate();
    // The page opens the copy next; its pi is running already and stops when idle.
    const row = proc.sessionFile ? await this.#catalog.row(proc.sessionFile) : null;
    if (!row) throw new ServiceError("failed", "The copy could not be read");
    return { sessionId, row };
  }
}

/** A refusal the sidebar names by its code (forkFailureMessage). */
function refusal(kind: "invalid" | "not_found" | "conflict", code: string, message: string, extra: Record<string, unknown> = {}): ServiceError {
  return new ServiceError(kind, message, { ...extra, code });
}

/** The session's own folder must still exist: pi will not open a session whose folder is gone. */
async function requireFolder(cwd: string): Promise<void> {
  if (!cwd || !(await isDirectory(cwd))) throw refusal("conflict", "cwd-missing", cwdMissingBody(cwd).error, { reason: "cwd-missing", cwd });
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then((s) => s.isDirectory(), () => false);
}
