// Which sessions work in a folder: what a new trust decision for the folder
// must restart (Settings › MCP's trust dialog, the Workflows page).
import { realpath } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";
import type { SessionProcess } from "./session-process.ts";

/** The sessions working in `folder` (a canonical path) or below it, their folders' links resolved. */
export async function sessionsWithin(sessions: readonly SessionProcess[], folder: string): Promise<SessionProcess[]> {
  const inside = await Promise.all(sessions.map(async (proc) => {
    const path = relative(folder, await realpath(proc.cwd).catch(() => proc.cwd));
    return path === "" || (!path.startsWith("..") && !isAbsolute(path));
  }));
  return sessions.filter((_, i) => inside[i]);
}
