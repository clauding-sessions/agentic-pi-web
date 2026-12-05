// A session's name is set through pi, which writes it (PLAN §8 E12: Pi2Web
// never writes a session's entries itself). A session pi does not run is
// opened for the change and closed again, unless someone started using it in
// between; a remote PC's session is resumed on its PC for that (T12.4).
import { existsSync } from "node:fs";
import { findSessionFile, readSessionCached, sessionsDir } from "@pi2web/session-files";
import { ServiceError, type ServerContext, type SessionProcess } from "@pi2web/server";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Sessions the user named since the server started: an automatic title never goes over theirs. */
export const userNamed = new Set<string>();

/**
 * False when neither pi nor a file has the session. `automatic`: a title that
 * leaves any name already there alone; checked again right before pi is told,
 * with nothing awaited in between, so a rename the user sends meanwhile wins.
 */
export async function renameSession(ctx: ServerContext, id: string, name: string, options: { automatic?: boolean } = {}): Promise<boolean> {
  if (!options.automatic) userNamed.add(id);
  const named = () => options.automatic === true && userNamed.has(id);
  const running = ctx.processes.get(id);
  if (running) {
    if (options.automatic) {
      const state = await running.client.request({ type: "get_state" });
      if (isRecord(state) && typeof state.sessionName === "string" && state.sessionName.trim()) return true;
    }
    if (named()) return true;
    await running.client.request({ type: "set_session_name", name });
    return true;
  }
  // A remote PC's session: its pi renames it there, resumed for the moment (T12.4).
  const proc = ctx.remote?.ownsSession(id) ? await ctx.processes.open({ sessionId: id, cwd: "" }) : await openLocal(ctx, id, options.automatic === true);
  if (!proc) return false;
  if (proc === "named") return true;
  try {
    if (!named()) await proc.client.request({ type: "set_session_name", name });
  } finally {
    if (!proc.busy) await ctx.processes.close(id);
  }
  return true;
}

/** The local session's pi, started on its file; "named" when an automatic title finds a name already. */
async function openLocal(ctx: ServerContext, id: string, automatic: boolean): Promise<SessionProcess | "named" | undefined> {
  const file = await findSessionFile(await sessionsDir(ctx.config), id);
  if (!file) return undefined;
  if (automatic && (await readSessionCached(file.path)).name) return "named";
  // pi refuses to open a session whose folder is gone (it offers a fork elsewhere instead).
  if (!file.cwd || !existsSync(file.cwd)) throw new ServiceError("conflict", "The session's folder no longer exists, so pi cannot open it to rename it");
  return ctx.processes.open({ sessionFile: file.path, cwd: file.cwd, sessionId: id });
}
