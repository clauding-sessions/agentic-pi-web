// pi's session files, read and never written (pi owns them; PLAN.md §7 E1):
// where they are, one by its id, its header, all of it, or one entry of it.
// Format: pi's docs/session-format.md. A line that does not parse is skipped,
// as pi's loader skips it.
import { readFileSync } from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isRecord } from "@pi2web/shared/is-record";

export interface SessionDirConfig {
  /** The user's home, for a `~` in pi's `sessionDir` setting. */
  home: string;
  /** pi's config directory. */
  piAgentDir: string;
  /** `PI_CODING_AGENT_SESSION_DIR` when set. */
  piSessionDir?: string | undefined;
}

export interface SessionFile {
  path: string;
  cwd: string;
}

export interface SessionHeader {
  type: "session";
  version?: number;
  id: string;
  timestamp?: string;
  cwd?: string;
  parentSession?: string;
  [field: string]: unknown;
}

/** One line of a session file after the header; only what Pi2Web reads is typed. */
export interface SessionEntry {
  type: string;
  id: string;
  parentId?: string | null;
  timestamp?: string;
  message?: { role?: string; content?: unknown; stopReason?: string; fullOutputPath?: unknown; [field: string]: unknown };
  name?: unknown;
  [field: string]: unknown;
}

export interface SessionContents {
  header: Partial<SessionHeader>;
  entries: SessionEntry[];
  /** Where pi resumes: the last entry written. */
  leafId: string | null;
  /** The latest `session_info` name, if any. */
  name: string | undefined;
}

/** pi's session format; older files are migrated in memory only (pi rewrites them when it opens them). */
export const CURRENT_SESSION_VERSION = 3;
/** A header longer than this is no header. */
export const HEADER_MAX_BYTES = 64 * 1024;

function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return resolve(path);
}

/** pi's session directory: the environment, else `sessionDir` in its settings, else `<agent dir>/sessions`. */
export async function sessionsDir(config: SessionDirConfig): Promise<string> {
  if (config.piSessionDir) return config.piSessionDir;
  return sessionsDirFromSettings(config, await readFile(join(config.piAgentDir, "settings.json"), "utf8").catch(() => undefined));
}

/** The same folder, read synchronously (the workflow engine's CLI session watcher needs it at start). */
export function sessionsDirSync(config: SessionDirConfig): string {
  if (config.piSessionDir) return config.piSessionDir;
  let text: string | undefined;
  try {
    text = readFileSync(join(config.piAgentDir, "settings.json"), "utf8");
  } catch {
    text = undefined;
  }
  return sessionsDirFromSettings(config, text);
}

/** `text` is pi's settings.json; a missing or unreadable one falls back to the agent folder, as pi does. */
function sessionsDirFromSettings(config: SessionDirConfig, text: string | undefined): string {
  try {
    const settings = JSON.parse(text ?? "null") as unknown;
    const dir = isRecord(settings) ? settings.sessionDir : undefined;
    if (typeof dir === "string" && dir.trim() !== "") return expandHome(dir.trim(), config.home);
  } catch {
    // Unreadable settings: pi falls back the same way.
  }
  return join(config.piAgentDir, "sessions");
}

/** Every `.jsonl` in the project folders of `dir`; folders that are links count, as in pi. */
export async function listSessionFiles(dir: string): Promise<string[]> {
  let folders: string[];
  try {
    folders = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => e.name);
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const folder of folders) {
    try {
      for (const name of await readdir(join(dir, folder))) if (name.endsWith(".jsonl")) files.push(join(dir, folder, name));
    } catch {
      // An unreadable folder is skipped, as pi skips it.
    }
  }
  return files;
}

/** The session id a file's name gives (`<timestamp>_<id>.jsonl`); only a hint, the header decides. */
export function sessionIdOfFile(path: string): string | undefined {
  return /_([\w-]+)\.jsonl$/.exec(path)?.[1];
}

/**
 * The file of session `id`: `<dir>/<folder>/<timestamp>_<id>.jsonl` whose
 * header names that id. The name is only a hint; the header decides.
 */
export async function findSessionFile(dir: string, id: string): Promise<SessionFile | undefined> {
  const suffix = `_${id}.jsonl`;
  for (const path of (await listSessionFiles(dir)).filter((p) => p.endsWith(suffix)).sort().reverse()) {
    const header = await readSessionHeader(path);
    if (header?.id === id && typeof header.cwd === "string") return { path, cwd: header.cwd };
  }
  return undefined;
}

/** The header: the file's first line, read no further than HEADER_MAX_BYTES. */
export async function readSessionHeader(path: string): Promise<SessionHeader | undefined> {
  let file;
  try {
    file = await open(path, "r");
    const buffer = Buffer.alloc(HEADER_MAX_BYTES);
    const { bytesRead } = await file.read(buffer, 0, HEADER_MAX_BYTES, 0);
    const end = buffer.subarray(0, bytesRead).indexOf(0x0a);
    const header = JSON.parse(buffer.subarray(0, end === -1 ? bytesRead : end).toString("utf8")) as unknown;
    return isRecord(header) && header.type === "session" && typeof header.id === "string" ? (header as SessionHeader) : undefined;
  } catch {
    return undefined;
  } finally {
    await file?.close();
  }
}

/** The lines of a session file as records; malformed lines are left out. */
export function parseSessionLines(text: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as unknown;
      if (isRecord(record)) records.push(record);
    } catch {
      // Skipped, as pi's loader skips it.
    }
  }
  return records;
}

/**
 * pi's migrations (session-manager.js: v1 → v2 adds the tree, v2 → v3 renames
 * `hookMessage` to `custom`), applied to the records in memory. A v1 file's
 * entries get ids from their position, so the same file always reads the same.
 */
export function migrateRecords(records: Record<string, unknown>[]): void {
  const header = records.find((r) => r.type === "session");
  const version = typeof header?.version === "number" ? header.version : 1;
  if (version >= CURRENT_SESSION_VERSION) return;
  if (version < 2) {
    let previous: string | null = null;
    const byIndex = records.map((r, i) => (r.type === "session" ? undefined : `v1-${i.toString(16).padStart(6, "0")}`));
    records.forEach((record, i) => {
      const id = byIndex[i];
      if (!id) return;
      record.id = id;
      record.parentId = previous;
      previous = id;
      if (record.type === "compaction" && typeof record.firstKeptEntryIndex === "number") {
        const kept = byIndex[record.firstKeptEntryIndex];
        if (kept) record.firstKeptEntryId = kept;
        delete record.firstKeptEntryIndex;
      }
    });
  }
  for (const record of records) {
    const message = record.message;
    if (record.type === "message" && isRecord(message) && message.role === "hookMessage") message.role = "custom";
  }
  if (header) header.version = CURRENT_SESSION_VERSION;
}

/** A whole session file, as pi reads it on resume. */
export async function readSessionFile(path: string): Promise<SessionContents> {
  return sessionContents(parseSessionLines(await readFile(path, "utf8")));
}

export function sessionContents(records: Record<string, unknown>[]): SessionContents {
  migrateRecords(records);
  let header: SessionContents["header"] = {};
  const entries: SessionEntry[] = [];
  for (const record of records) {
    if (record.type === "session") header = record as Partial<SessionHeader>;
    else if (typeof record.type === "string" && typeof record.id === "string") entries.push(record as SessionEntry);
  }
  let name: string | undefined;
  for (const entry of entries) {
    if (entry.type === "session_info") name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : undefined;
  }
  return { header, entries, leafId: entries.at(-1)?.id ?? null, name };
}

const SCAN_CHUNK_BYTES = 1024 * 1024;

/**
 * One entry by id without reading the whole file into memory (a deferred
 * thinking block or tool-result image of a large session, Pi Web #1812): only a
 * line holding the id as a JSON string is parsed. A legacy file is read whole,
 * since its ids come from the migration.
 */
export async function readSessionEntry(path: string, entryId: string): Promise<SessionEntry | undefined> {
  if (!entryId) return undefined;
  const header = await readSessionHeader(path);
  if (!header || (header.version ?? 1) < CURRENT_SESSION_VERSION) {
    return (await readSessionFile(path)).entries.find((e) => e.id === entryId);
  }
  const needle = Buffer.from(JSON.stringify(entryId));
  const file = await open(path, "r");
  try {
    const chunk = Buffer.alloc(SCAN_CHUNK_BYTES);
    let pending: Buffer[] = [];
    const match = (line: Buffer): SessionEntry | undefined => {
      if (line.indexOf(needle) === -1) return undefined;
      try {
        const entry = JSON.parse(line.toString("utf8")) as unknown;
        return isRecord(entry) && entry.type !== "session" && entry.id === entryId ? (entry as SessionEntry) : undefined;
      } catch {
        return undefined;
      }
    };
    for (;;) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      const data = chunk.subarray(0, bytesRead);
      let start = 0;
      for (let nl = data.indexOf(0x0a); nl !== -1; nl = data.indexOf(0x0a, start)) {
        const found = match(Buffer.concat([...pending, data.subarray(start, nl)]));
        if (found) return found;
        pending = [];
        start = nl + 1;
      }
      if (start < data.length) pending.push(Buffer.from(data.subarray(start)));
    }
    return match(Buffer.concat(pending));
  } finally {
    await file.close();
  }
}

/** Size and change time, the fingerprint caches compare; undefined when the file is gone. */
export async function fingerprint(path: string): Promise<{ size: number; mtimeMs: number; ino: number } | undefined> {
  try {
    const { size, mtimeMs, ino } = await stat(path);
    return { size, mtimeMs, ino };
  } catch {
    return undefined;
  }
}
