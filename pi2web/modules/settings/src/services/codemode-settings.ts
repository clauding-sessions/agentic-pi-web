// Code mode in pi's settings (Pi Web's lib/codemode-settings.ts, ADR 0006):
// - the one choice: "automatic" writes nothing (the MCP extension activates
//   `codemode` when a `codemode` server connects), "always" adds `+codemode`
//   to the global `defaultTools`;
// - `codemode.mode` ("on", pi's default, or "only") and
//   `codemode.inlineBudget`, as the codemode extension reads them.
// A trusted project's `.pi/settings.json` can decide any of them for its
// sessions whatever the global value; that is reported, never written.
// Writes go through pi-config (pi's lock, only the changed key).
import { globalSettingsPath, modifySettingsFile, projectSettingsPath, readSettingsFile, type Settings } from "@pi2web/pi-config";
import type { CodemodeInlineBudgetSetting, CodemodeModeSetting, McpCodemodePreference } from "@pi2web/shared/mcp-api-types";
import { isRecord } from "@pi2web/shared/is-record";

export const DEFAULT_TOOLS = ["read", "bash", "edit", "write"];
export const CODEMODE_INLINE_BUDGET_DEFAULT = 3000;
export const CODEMODE_INLINE_BUDGET_MAX = 1_000_000;
/** A `defaultTools` entry that adds (`+name`) or removes (`-name`) a tool rather than naming one. */
export const isModifier = (entry: string) => entry.startsWith("+") || entry.startsWith("-");

/** A settings object's `defaultTools`; throws for one pi would refuse. */
export function defaultToolEntries(settings: Settings): string[] | undefined {
  if (settings.defaultTools === undefined) return undefined;
  if (!Array.isArray(settings.defaultTools) || settings.defaultTools.some((n) => typeof n !== "string")) throw new Error("Invalid settings.json: defaultTools must be an array of strings");
  return [...(settings.defaultTools as string[])];
}

/** pi's rule: plain names replace the defaults, then each `+name` adds and each `-name` removes, in order. */
export function resolveDefaultToolEntries(entries: readonly string[]): string[] {
  const plain = entries.filter((e) => !isModifier(e));
  const tools = plain.length > 0 || entries.length === 0 ? plain : [...DEFAULT_TOOLS];
  for (const entry of entries) {
    if (!isModifier(entry)) continue;
    const name = entry.slice(1);
    const index = tools.indexOf(name);
    if (entry.startsWith("+") && index === -1 && name) tools.push(name);
    else if (entry.startsWith("-") && index !== -1) tools.splice(index, 1);
  }
  return tools;
}

export const codemodePreferenceOf = (entries: readonly string[] | undefined): McpCodemodePreference =>
  entries !== undefined && resolveDefaultToolEntries(entries).includes("codemode") ? "always" : "automatic";

/** The entries for `preference`, edited minimally; undefined removes the key. */
export function withCodemodePreference(entries: readonly string[] | undefined, preference: McpCodemodePreference): string[] | undefined {
  const kept = (entries ?? []).filter((e) => (isModifier(e) ? e.slice(1) : e) !== "codemode");
  if (preference === "always") return [...kept, "+codemode"];
  if (kept.length > 0) return kept;
  return entries !== undefined && entries.some((e) => !isModifier(e)) ? [] : undefined;
}

/** pi's merge of `defaultTools`: a project list with a plain name replaces the global one, one of only modifiers is appended. */
function mergedDefaultTools(global: string[] | undefined, project: unknown): string[] | undefined {
  if (!Array.isArray(project) || project.some((e) => typeof e !== "string")) return global;
  const list = project as string[];
  return list.some((e) => !isModifier(e)) ? list : [...(global ?? []), ...list];
}

const invalidText = (raw: unknown) => {
  const json = JSON.stringify(raw) ?? String(raw);
  return json.length > 60 ? `${json.slice(0, 59)}…` : json;
};
const codemodeValue = (settings: Settings, key: "mode" | "inlineBudget") => (isRecord(settings.codemode) ? settings.codemode[key] : undefined);

export function codemodeModeSetting(raw: unknown): CodemodeModeSetting {
  if (raw === "only") return { value: "only" };
  if (raw === undefined || raw === "on") return { value: "on" };
  return { value: "on", invalid: invalidText(raw) };
}

export function inlineBudgetSetting(raw: unknown): CodemodeInlineBudgetSetting {
  if (raw === undefined) return {};
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return { value: raw };
  return { invalid: invalidText(raw) };
}

export const isCodemodeInlineBudget = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= CODEMODE_INLINE_BUDGET_MAX;

/** The global choices, and the settings they were read from. */
export interface CodemodeGlobal {
  settings: Settings;
  /** Missing, with `preferenceError`, for a `defaultTools` pi would refuse. */
  preference?: McpCodemodePreference;
  preferenceError?: string;
  mode: CodemodeModeSetting;
  inlineBudget: CodemodeInlineBudgetSetting;
}

/** What a trusted project's settings decide, whatever the global value. */
export interface ProjectCodemode {
  preference?: McpCodemodePreference;
  mode?: CodemodeModeSetting;
  inlineBudget?: CodemodeInlineBudgetSetting;
  settingsPath: string;
}

export async function readCodemodeGlobal(agentDir: string): Promise<CodemodeGlobal> {
  const settings = await readSettingsFile(globalSettingsPath(agentDir));
  let preference: McpCodemodePreference | undefined;
  let preferenceError: string | undefined;
  try {
    preference = codemodePreferenceOf(defaultToolEntries(settings));
  } catch (error) {
    preferenceError = error instanceof Error ? error.message : "defaultTools cannot be read";
  }
  return { settings, ...(preference ? { preference } : {}), ...(preferenceError ? { preferenceError } : {}), mode: codemodeModeSetting(codemodeValue(settings, "mode")), inlineBudget: inlineBudgetSetting(codemodeValue(settings, "inlineBudget")) };
}

/** What a trusted project's settings decide for its sessions whatever the global value; read leniently (pi reads a broken file as empty). */
export async function readProjectCodemode(cwd: string): Promise<ProjectCodemode> {
  const settingsPath = projectSettingsPath(cwd);
  const project = await readSettingsFile(settingsPath).catch(() => ({}) as Settings);
  const result: ProjectCodemode = { settingsPath };
  // The project decides when both global choices give its sessions the same answer.
  const auto = codemodePreferenceOf(mergedDefaultTools(undefined, project.defaultTools));
  const always = codemodePreferenceOf(mergedDefaultTools(["+codemode"], project.defaultTools));
  if (auto === always) result.preference = auto;
  // pi merges `codemode` one level deep; a project `codemode` that is not an object replaces it whole.
  const projectValue = (key: "mode" | "inlineBudget") => {
    if (project.codemode === undefined) return undefined;
    if (!isRecord(project.codemode)) return { raw: undefined };
    return Object.hasOwn(project.codemode, key) ? { raw: project.codemode[key] } : undefined;
  };
  const mode = projectValue("mode");
  if (mode) result.mode = codemodeModeSetting(mode.raw);
  const budget = projectValue("inlineBudget");
  if (budget) result.inlineBudget = inlineBudgetSetting(budget.raw);
  return result;
}

/** Writes the global preference only when it changes. */
export async function writeCodemodePreference(agentDir: string, preference: McpCodemodePreference): Promise<McpCodemodePreference> {
  const next = await modifySettingsFile(globalSettingsPath(agentDir), (settings) => {
    const entries = defaultToolEntries(settings);
    if (codemodePreferenceOf(entries) === preference) return undefined;
    return { defaultTools: withCodemodePreference(entries, preference) };
  });
  return codemodePreferenceOf(defaultToolEntries(next));
}

/** Stores `codemode[key]` (undefined removes it, and an emptied `codemode`); a `codemode` that is not an object is refused. */
async function writeCodemodeValue(agentDir: string, key: "mode" | "inlineBudget", value: unknown, same: (stored: unknown) => boolean): Promise<unknown> {
  const next = await modifySettingsFile(globalSettingsPath(agentDir), (settings) => {
    if (same(codemodeValue(settings, key))) return undefined;
    const codemode = settings.codemode;
    if (codemode !== undefined && !isRecord(codemode)) throw new Error("Invalid settings.json: codemode must be an object");
    const updated: Record<string, unknown> = { ...(codemode ?? {}) };
    if (value === undefined) Reflect.deleteProperty(updated, key);
    else updated[key] = value;
    return { codemode: Object.keys(updated).length > 0 ? updated : undefined };
  });
  return codemodeValue(next, key);
}

export async function writeCodemodeMode(agentDir: string, mode: "on" | "only"): Promise<CodemodeModeSetting> {
  const stored = await writeCodemodeValue(agentDir, "mode", mode === "only" ? "only" : undefined, (s) => (mode === "only" ? s === "only" : s === undefined || s === "on"));
  return codemodeModeSetting(stored);
}

export async function writeCodemodeInlineBudget(agentDir: string, budget: number | undefined): Promise<CodemodeInlineBudgetSetting> {
  return inlineBudgetSetting(await writeCodemodeValue(agentDir, "inlineBudget", budget, (s) => s === budget));
}
