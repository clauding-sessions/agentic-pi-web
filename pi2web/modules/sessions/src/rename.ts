// A session's name is set through pi, which writes it (PLAN §8 E12: Pi2Web
// never writes a session's entries itself). A session pi does not run is
// opened for the change and closed again, unless someone started using it in
// between.
import { existsSync } from "node:fs";
import { findSessionFile, readSessionCached, sessionsDir } from "@pi2web/session-files";
import { fail, type ServerContext } from "@pi2web/server";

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
  const file = await findSessionFile(await sessionsDir(ctx.config), id);
  if (!file) return false;
  if (options.automatic && (await readSessionCached(file.path)).name) return true;
  // pi refuses to open a session whose folder is gone (it offers a fork elsewhere instead).
  if (!file.cwd || !existsSync(file.cwd)) fail(409, "The session's folder no longer exists, so pi cannot open it to rename it");
  const proc = await ctx.processes.open({ sessionFile: file.path, cwd: file.cwd, sessionId: id });
  try {
    if (!named()) await proc.client.request({ type: "set_session_name", name });
  } finally {
    if (!proc.busy) await ctx.processes.close(id);
  }
  return true;
}
