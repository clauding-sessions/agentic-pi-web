// The built-in subagents switch and their concurrency limit (Pi Web's
// lib/subagent-settings.ts), in `<agent dir>/agents/settings.json`, the file
// Pi Web kept them in, so a switch carries over. The subagents module (T7.3)
// reads it, and keeps there the built-in profiles switched off by name.
// Read as a regular file up to 1 MiB; written atomically with 0600, every
// other key kept; a file that is not a JSON object is never overwritten.
import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readJsonObjectSync, readSettingsFile } from "@pi2web/pi-config";

export const DEFAULT_SUBAGENT_MAX_CONCURRENT = 10;
export const MAX_SUBAGENT_MAX_CONCURRENT = 32;

export interface SubagentSettings {
  builtInEnabled: boolean;
  maxConcurrent: number;
  /** Built-in profiles switched off, by name as written (matched without case). */
  disabledBuiltIns: string[];
}

export const subagentSettingsPath = (agentDir: string) => join(agentDir, "agents", "settings.json");

/** Names as authored, trimmed, once each; a name no built-in claims is kept (a newer build wrote it). */
function disabledNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    const name = typeof entry === "string" ? entry.trim() : "";
    if (name && !names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
  }
  return names;
}

const view = (stored: Record<string, unknown>): SubagentSettings => ({
  builtInEnabled: stored.builtInEnabled === true,
  disabledBuiltIns: disabledNames(stored.disabledBuiltIns),
  maxConcurrent: typeof stored.maxConcurrent === "number" && Number.isInteger(stored.maxConcurrent) && stored.maxConcurrent >= 1 && stored.maxConcurrent <= MAX_SUBAGENT_MAX_CONCURRENT ? stored.maxConcurrent : DEFAULT_SUBAGENT_MAX_CONCURRENT,
});

export async function readSubagentSettings(agentDir: string): Promise<SubagentSettings> {
  return view(await readSettingsFile(subagentSettingsPath(agentDir)));
}

/** The same, read synchronously for the workflow engine's checks; a file that cannot be read counts as the defaults (subagents off). */
export function readSubagentSettingsSync(agentDir: string): SubagentSettings {
  return view(readJsonObjectSync(subagentSettingsPath(agentDir), 1024 * 1024) ?? {});
}

let queue: Promise<unknown> = Promise.resolve();

export function writeSubagentSettings(agentDir: string, changes: Partial<Omit<SubagentSettings, "disabledBuiltIns">>): Promise<SubagentSettings> {
  return write(agentDir, (stored) => ({ ...stored, version: 1, ...changes }));
}

/** Switches a built-in profile by name; the list is edited minimally (names it does not touch stay as written). */
export function writeDisabledBuiltIn(agentDir: string, name: string, disabled: boolean): Promise<SubagentSettings> {
  return write(agentDir, (stored) => {
    const current = disabledNames(stored.disabledBuiltIns);
    const key = name.trim().toLowerCase();
    const has = current.some((n) => n.toLowerCase() === key);
    if (has === disabled) return undefined;
    return { ...stored, version: 1, disabledBuiltIns: disabled ? [...current, name.trim()] : current.filter((n) => n.toLowerCase() !== key) };
  });
}

function write(agentDir: string, change: (stored: Record<string, unknown>) => Record<string, unknown> | undefined): Promise<SubagentSettings> {
  const run = queue.then(async () => {
    const path = subagentSettingsPath(agentDir);
    const stored = await readSettingsFile(path);
    const next = change(stored);
    if (!next) return view(stored);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(next, null, 2), { mode: 0o600, flag: "wx" });
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    return view(next);
  });
  queue = run.catch(() => undefined);
  return run;
}
