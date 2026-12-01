// Where pi keeps a session's file, found by the session's id. The first piece
// of T4.1: a page that streams a session whose pi is not running needs its
// file and folder to start it again. Read only; pi owns the files.
import { open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expandHome, type Config } from "@pi2web/server";

export interface SessionFile {
  path: string;
  cwd: string;
}

/** pi's session directory: the environment, else `sessionDir` in its settings, else `<agent dir>/sessions`. */
export async function sessionsDir(config: Pick<Config, "home" | "piAgentDir" | "piSessionDir">): Promise<string> {
  if (config.piSessionDir) return config.piSessionDir;
  try {
    const settings = JSON.parse(await readFile(join(config.piAgentDir, "settings.json"), "utf8")) as unknown;
    const dir = (settings as { sessionDir?: unknown } | null)?.sessionDir;
    if (typeof dir === "string" && dir.trim() !== "") return expandHome(dir.trim(), config.home);
  } catch {
    // No settings, or none readable: pi falls back the same way.
  }
  return join(config.piAgentDir, "sessions");
}

/**
 * The file of session `id`: `<dir>/<folder>/<timestamp>_<id>.jsonl` whose
 * header names that id. Undefined when there is none.
 */
export async function findSessionFile(dir: string, id: string): Promise<SessionFile | undefined> {
  const suffix = `_${id}.jsonl`;
  let folders: string[];
  try {
    folders = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return undefined;
  }
  for (const folder of folders) {
    let names: string[];
    try {
      names = await readdir(join(dir, folder));
    } catch {
      continue;
    }
    for (const name of names.filter((n) => n.endsWith(suffix)).sort().reverse()) {
      const path = join(dir, folder, name);
      const header = await readHeader(path);
      if (header?.id === id && typeof header.cwd === "string") return { path, cwd: header.cwd };
    }
  }
  return undefined;
}

const HEADER_MAX_BYTES = 64 * 1024;

/** The session header: the file's first line. */
async function readHeader(path: string): Promise<{ id?: unknown; cwd?: unknown } | undefined> {
  let file;
  try {
    file = await open(path, "r");
    const buffer = Buffer.alloc(HEADER_MAX_BYTES);
    const { bytesRead } = await file.read(buffer, 0, HEADER_MAX_BYTES, 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    const end = text.indexOf("\n");
    const header = JSON.parse(end === -1 ? text : text.slice(0, end)) as unknown;
    return typeof header === "object" && header !== null && (header as { type?: unknown }).type === "session"
      ? (header as { id?: unknown; cwd?: unknown })
      : undefined;
  } catch {
    return undefined;
  } finally {
    await file?.close();
  }
}
