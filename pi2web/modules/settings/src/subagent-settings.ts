// The built-in subagents switch and their concurrency limit (Pi Web's
// lib/subagent-settings.ts), in `<agent dir>/agents/settings.json`, the file
// Pi Web kept them in, so a switch carries over. The bridge (T7.3) reads it.
// Read as a regular file up to 1 MiB; written atomically with 0600, every
// other key kept; a file that is not a JSON object is never overwritten.
import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readSettingsFile } from "@pi2web/pi-config";

export const DEFAULT_SUBAGENT_MAX_CONCURRENT = 10;
export const MAX_SUBAGENT_MAX_CONCURRENT = 32;

export interface SubagentSettings {
  builtInEnabled: boolean;
  maxConcurrent: number;
}

export const subagentSettingsPath = (agentDir: string) => join(agentDir, "agents", "settings.json");

const view = (stored: Record<string, unknown>): SubagentSettings => ({
  builtInEnabled: stored.builtInEnabled === true,
  maxConcurrent: typeof stored.maxConcurrent === "number" && Number.isInteger(stored.maxConcurrent) && stored.maxConcurrent >= 1 && stored.maxConcurrent <= MAX_SUBAGENT_MAX_CONCURRENT ? stored.maxConcurrent : DEFAULT_SUBAGENT_MAX_CONCURRENT,
});

export async function readSubagentSettings(agentDir: string): Promise<SubagentSettings> {
  return view(await readSettingsFile(subagentSettingsPath(agentDir)));
}

let queue: Promise<unknown> = Promise.resolve();

export function writeSubagentSettings(agentDir: string, changes: Partial<SubagentSettings>): Promise<SubagentSettings> {
  const run = queue.then(async () => {
    const path = subagentSettingsPath(agentDir);
    const stored = await readSettingsFile(path);
    const next = { ...stored, version: 1, ...changes };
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
