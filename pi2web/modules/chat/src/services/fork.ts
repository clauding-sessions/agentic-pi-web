// Fork from a message and /clone (T14.4, T4.3/1–3): pi's SessionManager in
// the control process's bridge copies the branch into a new session
// (copySessionBranch), as pi's /fork and /clone copy it. The session itself
// is left alone: a run goes on, its pages stay, and it needs no pi to be
// copied. Extensions' `session_before_fork` hooks do not run, since no
// session is replaced. The page that asked opens the copy. A remote PC's
// session (T12.4/6) is copied on its PC, by its own pi there: it is resumed
// first when it does not run, as a rename does, and the copy is a session of
// the same PC.
import { existsSync } from "node:fs";
import { copySessionBranch, ServiceError, type ProcessManager, type RemoteSessionHost, type ServerContext, type SessionProcess } from "@pi2web/server";
import { findSessionFile, sessionsDir } from "@pi2web/session-files";
import type { z } from "zod";
import type { CloneCommandSchema, ForkCommandSchema } from "../models/schemas.ts";
import type { SessionAdapter } from "./session-adapter.ts";

export type CopyCommand = z.infer<typeof ForkCommandSchema> | z.infer<typeof CloneCommandSchema>;

export interface CopyResult {
  cancelled: boolean;
  newSessionId?: string;
  /** Fork only: the text of the message forked from, for the copy's composer. */
  text?: string;
}

/** A fork or clone of session `sessionId`: only its file is needed, never its pi. */
export async function copySessionById(ctx: ServerContext, sessionId: string, command: CopyCommand, adapterOf: (proc: SessionProcess) => SessionAdapter | undefined): Promise<CopyResult> {
  if (ctx.remote?.ownsSession(sessionId)) return copyRemoteSession(ctx, ctx.remote, sessionId, command, adapterOf);
  const proc = ctx.processes.get(sessionId);
  const file = proc ? proc.sessionFile : (await findSessionFile(await sessionsDir(ctx.config), sessionId))?.path;
  if (!proc && !file) throw new ServiceError("not_found", "Session not found");
  return copySession(ctx.processes, file, command, proc && adapterOf(proc));
}

/**
 * Copies the session in `file`: a fork ends before the message `entryId`, a clone at the branch the page shows
 * (`leafId`; without one, the file's leaf). `adapter` (the session's running pi, if any) shows the copy in the
 * Debug panel while it is made. A session pi has not written yet has nothing to clone.
 */
export async function copySession(processes: ProcessManager, file: string | undefined, command: CopyCommand, adapter?: SessionAdapter): Promise<CopyResult> {
  if (!file || !existsSync(file)) {
    if (command.type === "clone") return { cancelled: true };
    throw new ServiceError("conflict", "This session has not been saved yet. Send a message before forking it.");
  }
  if (adapter) adapter.copying = command.type;
  try {
    const copy = await copySessionBranch(
      processes,
      command.type === "fork" ? { file, position: "before", entryId: command.entryId } : { file, position: "at", entryId: command.leafId ?? null },
    );
    return { cancelled: false, newSessionId: copy.sessionId, ...(copy.text !== undefined ? { text: copy.text } : {}) };
  } finally {
    if (adapter?.copying === command.type) adapter.copying = undefined;
  }
}

async function copyRemoteSession(
  ctx: ServerContext,
  remote: RemoteSessionHost,
  sessionId: string,
  command: CopyCommand,
  adapterOf: (proc: SessionProcess) => SessionAdapter | undefined,
): Promise<CopyResult> {
  const proc = ctx.processes.get(sessionId) ?? (await ctx.processes.open({ sessionId, cwd: "" }));
  const adapter = adapterOf(proc);
  if (adapter) adapter.copying = command.type;
  try {
    const copy = await remote.copy(sessionId, command.type === "fork" ? { position: "before", entryId: command.entryId } : { position: "at", entryId: command.leafId ?? null });
    return { cancelled: false, newSessionId: copy.sessionId, ...(copy.text !== undefined ? { text: copy.text } : {}) };
  } finally {
    if (adapter?.copying === command.type) adapter.copying = undefined;
  }
}
