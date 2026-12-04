// pi's settings files (docs/settings.md): the global `<agent dir>/settings.json`
// and a trusted project's `<cwd>/.pi/settings.json`, which overrides it (nested
// objects merged, everything else replaced). Pi2Web writes them the way pi's
// SettingsManager does: under pi's lock, the file read again, only
// the changed keys replaced, the rest kept as they are, written in place (a
// linked settings.json stays a link). A file pi could not read is never
// written, or its contents would be lost.
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { isRecord } from "@pi2web/shared/is-record";
import { withPiLock } from "./lock.ts";

export type Settings = Record<string, unknown>;

const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;

export class SettingsFileError extends Error {
  override name = "SettingsFileError";
}

export function globalSettingsPath(agentDir: string): string {
  return join(agentDir, "settings.json");
}

export function projectSettingsPath(cwd: string): string {
  return join(cwd, ".pi", "settings.json");
}

/** `~/.pi/agent/settings.json` reads better in a banner than the full path. */
export function displayPath(path: string, home = homedir()): string {
  if (!home || !path.startsWith(home)) return path;
  const rest = path.slice(home.length);
  return rest === "" || rest.startsWith(sep) ? `~${rest}` : path;
}

/**
 * A small JSON object file read synchronously, for callers that cannot wait
 * (the workflow engine validates synchronously). No lock: a file being written
 * reads as broken, and the caller fails closed. `{}` when missing; undefined
 * when it cannot be used.
 */
export function readJsonObjectSync(path: string, maxBytes = MAX_SETTINGS_BYTES): Record<string, unknown> | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? {} : undefined;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxBytes) return undefined;
    const text = readFileSync(fd, "utf8").replace(/^\uFEFF/, "");
    if (!text.trim()) return {};
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** A settings file's object; `{}` when it is missing. Throws SettingsFileError when it cannot be used. */
export async function readSettingsFile(path: string): Promise<Settings> {
  let handle;
  try {
    // O_NONBLOCK: a FIFO in its place must not hang the server.
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new SettingsFileError(`${displayPath(path)} cannot be read`);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_SETTINGS_BYTES) throw new SettingsFileError(`${displayPath(path)} is not a readable file`);
    const text = (await handle.readFile("utf8")).replace(/^\uFEFF/, "");
    if (!text.trim()) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new SettingsFileError(`${displayPath(path)} is not valid JSON`);
    }
    if (!isRecord(parsed)) throw new SettingsFileError(`${displayPath(path)} is not a JSON object`);
    return parsed;
  } finally {
    await handle.close();
  }
}

/** A settings file, or `{}` when it is missing or broken (pi then runs on the other file and defaults). */
export async function readSettingsLenient(path: string): Promise<Settings> {
  return readSettingsFile(path).catch(() => ({}));
}

/** pi's deepMergeSettings: project values win; plain objects merge one level down. */
export function mergeSettings(global: Settings, project: Settings): Settings {
  const merged: Settings = { ...global };
  for (const [key, value] of Object.entries(project)) {
    if (value === undefined) continue;
    const base = merged[key];
    merged[key] = isRecord(value) && isRecord(base) ? { ...base, ...value } : value;
  }
  return merged;
}

/**
 * Sets (or with `undefined` removes) top-level keys of the global settings,
 * under pi's lock. Nested objects are replaced as given; read them first to
 * change one entry.
 */
export async function updateGlobalSettings(agentDir: string, changes: Settings): Promise<Settings> {
  return modifySettingsFile(globalSettingsPath(agentDir), () => changes);
}

/**
 * Reads a settings file under pi's lock and sets (or with `undefined` removes)
 * the top-level keys `change` returns for what it read; nothing is written
 * when it returns none. The project file only for a folder pi trusts: the
 * caller checks.
 */
export async function modifySettingsFile(path: string, change: (current: Settings) => Settings | undefined): Promise<Settings> {
  return withPiLock(path, async () => {
    const current = await readSettingsFile(path);
    const changes = change(current);
    if (!changes || Object.keys(changes).length === 0) return current;
    const next: Settings = { ...current };
    for (const [key, value] of Object.entries(changes)) {
      if (key === "__proto__") continue;
      if (value === undefined) Reflect.deleteProperty(next, key);
      else next[key] = value;
    }
    await writeFile(path, JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600 });
    return next;
  });
}

export const NOTICE_KEYS = ["cacheMisses", "cacheWarming", "compactionCosts", "reasoningDrops"] as const;
export type NoticeFlags = Record<(typeof NOTICE_KEYS)[number], boolean>;

/** One settings object's `notices` keys, after pi's migration of the legacy `showCacheMissNotices`. */
export function noticesOf(settings: Settings): Partial<NoticeFlags> {
  const legacy = typeof settings.showCacheMissNotices === "boolean" ? settings.showCacheMissNotices : undefined;
  const notices = isRecord(settings.notices) ? settings.notices : {};
  const out: Partial<NoticeFlags> = {};
  for (const key of NOTICE_KEYS) {
    const value = typeof notices[key] === "boolean" ? notices[key] : legacy;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** pi's `getNotices()` for a folder: a trusted project's keys over the global ones, off by default; a broken file counts as empty. */
export async function readNoticeSettings(agentDir: string, cwd: string | undefined, projectTrusted: boolean): Promise<NoticeFlags> {
  const global = noticesOf(await readSettingsLenient(globalSettingsPath(agentDir)));
  const project = cwd && projectTrusted ? noticesOf(await readSettingsLenient(projectSettingsPath(cwd))) : {};
  return { cacheMisses: false, cacheWarming: false, compactionCosts: false, reasoningDrops: false, ...global, ...project };
}
