// pi's `<agent dir>/models.json` (docs/models.md): custom providers and
// overrides of built-in ones. Read as leniently as pi reads it (BOM, `//`
// comments, trailing commas); a file pi could not use is never replaced, since
// the panel saves its whole draft and would otherwise drop what it never saw.
// It may hold API keys: written atomically with mode 0600, through a link to
// its target (a dotfiles setup), never over the link itself.
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { isRecord } from "@pi2web/shared/is-record";
import { stripJsonComments } from "@pi2web/shared/jsonc";
import { displayPath } from "./settings.ts";

const MAX_MODELS_BYTES = 8 * 1024 * 1024;
const COST_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const;

/** models.json exists but cannot be used, so it must not be replaced. */
export class ModelsJsonError extends Error {
  override name = "ModelsJsonError";
}

export function modelsJsonPath(agentDir: string): string {
  return join(agentDir, "models.json");
}

export async function readModelsJson(agentDir: string): Promise<Record<string, unknown>> {
  const path = modelsJsonPath(agentDir);
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { providers: {} };
    throw new ModelsJsonError(`${displayPath(path)} cannot be read`);
  }
  let parsed: unknown;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_MODELS_BYTES) throw new ModelsJsonError(`${displayPath(path)} is not a readable file`);
    const text = (await handle.readFile("utf8")).replace(/^\uFEFF/, "");
    if (!text.trim()) return { providers: {} };
    try {
      parsed = JSON.parse(stripJsonComments(text));
    } catch {
      throw new ModelsJsonError(`${displayPath(path)} is not valid JSON`);
    }
  } finally {
    await handle.close();
  }
  if (!isRecord(parsed)) throw new ModelsJsonError(`${displayPath(path)} is not a JSON object`);
  return parsed;
}

/** Fills a partial cost group with zeros, drops an empty or invalid one, and drops models without an id. */
export function normalizeModelsJson(data: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(data);
  if (!isRecord(out.providers)) return out;
  for (const provider of Object.values(out.providers)) {
    if (!isRecord(provider) || !Array.isArray(provider.models)) continue;
    provider.models = provider.models.filter((m) => !isRecord(m) || typeof m.id !== "string" || m.id.trim().length > 0);
    for (const model of provider.models as unknown[]) {
      if (!isRecord(model) || !("cost" in model)) continue;
      const cost = model.cost;
      const given = isRecord(cost) ? COST_KEYS.filter((key) => cost[key] !== undefined) : [];
      if (!isRecord(cost) || given.length === 0 || given.some((key) => typeof cost[key] !== "number" || !Number.isFinite(cost[key]))) {
        delete model.cost;
        continue;
      }
      model.cost = { ...cost, ...Object.fromEntries(COST_KEYS.map((key) => [key, cost[key] ?? 0])) };
    }
  }
  return out;
}

export async function writeModelsJson(agentDir: string, data: Record<string, unknown>): Promise<void> {
  const path = modelsJsonPath(agentDir);
  // Refuse to replace a file the panel could not read: the draft was not built from it.
  await readModelsJson(agentDir);
  let target = path;
  if ((await lstat(path).catch(() => undefined))?.isSymbolicLink()) {
    target = await realpath(path).catch(() => {
      throw new ModelsJsonError(`${displayPath(path)} is a link to nothing`);
    });
  }
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temp = join(dirname(target), `.models.json.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temp, JSON.stringify(normalizeModelsJson(data), null, 2), { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

/** Provider display names models.json gives (`name`), by provider id. */
export function providerNamesFrom(models: Record<string, unknown>): Map<string, string> {
  const names = new Map<string, string>();
  if (!isRecord(models.providers)) return names;
  for (const [id, entry] of Object.entries(models.providers)) {
    if (isRecord(entry) && typeof entry.name === "string" && entry.name.trim()) names.set(id, entry.name.trim());
  }
  return names;
}

/**
 * Providers models.json defines as a whole (an endpoint and a model list), as
 * opposed to built-in ones it only adjusts. pi's list of built-in providers is
 * not reachable over RPC, so this is the file's own description of the entry.
 */
export function customProviderIds(models: Record<string, unknown>): Set<string> {
  const ids = new Set<string>();
  if (!isRecord(models.providers)) return ids;
  for (const [id, entry] of Object.entries(models.providers)) {
    if (isRecord(entry) && typeof entry.baseUrl === "string" && entry.baseUrl.trim() && Array.isArray(entry.models) && entry.models.length > 0) ids.add(id);
  }
  return ids;
}
