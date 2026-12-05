// Switching packages off and on, as Pi Web did: a disabled package is its
// settings entry with all four resource lists empty (what `pi config` writes
// for "none"); enabling drops those lists again and keeps every other key.
// pi has no CLI command for it, so Pi2Web writes the settings file itself,
// under pi's lock (pi-config), changing only the `packages` key.
import { globalSettingsPath, modifySettingsFile, projectSettingsPath } from "@pi2web/pi-config";
import { isRecord } from "@pi2web/shared/is-record";
import { isDisabledEntry } from "./plugin-list.ts";
import { RESOURCE_TYPES } from "./plugin-resources.ts";
import type { PluginScope, PluginToggleResult } from "../models/plugin-types.ts";

export const UNTRUSTED_PROJECT = "Project resources must be trusted before modifying project plugins";
const FILTERED = "Has resource filters, which disabling would remove; use the package's own switch";
const MISSING = "Package is not configured";

const sourceOf = (entry: unknown) => (typeof entry === "string" ? entry : isRecord(entry) && typeof entry.source === "string" ? entry.source : undefined);
/** An enabled object entry: it filters the package or sets `autoload`, which disabling would lose. */
const hasEntrySettings = (entry: unknown) => isRecord(entry) && !isDisabledEntry(entry);

function toggled(entry: unknown, disabled: boolean): unknown {
  const source = sourceOf(entry) as string;
  if (disabled) return { ...(isRecord(entry) ? entry : { source }), extensions: [], skills: [], prompts: [], themes: [] };
  if (!isRecord(entry)) return entry;
  const rest: Record<string, unknown> = { ...entry };
  for (const type of RESOURCE_TYPES) Reflect.deleteProperty(rest, type);
  return Object.keys(rest).length > 1 ? rest : source;
}

/**
 * Sets the packages of one scope off or on in one write. An entry already as
 * asked stays exactly as it is; with `keepFiltered` ("Disable all") a filtered
 * entry is left alone rather than stripped. Returns an error per source it
 * did not change for a reason.
 */
async function setScope(path: string, sources: readonly string[], disabled: boolean, keepFiltered: boolean): Promise<Map<string, string>> {
  const errors = new Map<string, string>(sources.map((s) => [s, MISSING]));
  try {
    await modifySettingsFile(path, (current) => {
      const list = Array.isArray(current.packages) ? (current.packages as unknown[]) : [];
      let changed = false;
      const next = list.map((entry) => {
        const source = sourceOf(entry);
        if (source === undefined || !sources.includes(source)) return entry;
        errors.delete(source);
        if (isDisabledEntry(entry) === disabled) return entry;
        if (disabled && keepFiltered && hasEntrySettings(entry)) {
          errors.set(source, FILTERED);
          return entry;
        }
        changed = true;
        return toggled(entry, disabled);
      });
      return changed ? { packages: next } : undefined;
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Settings cannot be written";
    for (const source of sources) errors.set(source, message);
  }
  return errors;
}

export interface ToggleTarget {
  agentDir: string;
  cwd: string;
  projectTrusted: boolean;
}

/** Each package gets its own result: one refused (untrusted project, gone, filtered) does not stop the rest. */
export async function setPackagesDisabled(
  target: ToggleTarget,
  packages: readonly { source: string; scope: PluginScope }[],
  disabled: boolean,
  keepFiltered: boolean,
): Promise<PluginToggleResult[]> {
  const errors = new Map<string, string>();
  for (const scope of ["global", "project"] as const) {
    const sources = packages.filter((p) => p.scope === scope).map((p) => p.source);
    if (sources.length === 0) continue;
    if (scope === "project" && !target.projectTrusted) {
      for (const source of sources) errors.set(`${scope}\0${source}`, UNTRUSTED_PROJECT);
      continue;
    }
    const path = scope === "global" ? globalSettingsPath(target.agentDir) : projectSettingsPath(target.cwd);
    for (const [source, error] of await setScope(path, sources, disabled, keepFiltered)) errors.set(`${scope}\0${source}`, error);
  }
  return packages.map((p) => {
    const error = errors.get(`${p.scope}\0${p.source}`);
    return error ? { ...p, error } : { ...p };
  });
}
