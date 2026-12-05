// Settings › MCP Code mode: the effective preference, mode and inline budget, and the notices that explain them.

import type { CodemodeInlineBudgetSetting, CodemodeMode, CodemodeModeSetting, McpCodemodePreference, McpServerInfo } from "@pi2web/shared/mcp-api-types";
import type { McpCodemodeInfo, McpCodemodeInlineBudget, McpCodemodeMode, McpResponse } from "@pi2web/shared/mcp-api-responses";
import { mcpProjectServersLoad, type McpStateTone } from "./rows";
import type { McpNoticeText } from "./groups";

/** The `autoEnableCodemode` a session started now reads, and the file that sets it. */
export type McpAutoEnableCodemode = { value: true; path?: string } | { value: false; path: string };

/**
 * `autoEnableCodemode` as the SDK's `loadMcpConfig()` merges it: the project
 * file's value where a session reads that file, else the global file's, else
 * true. The MCP extension reads it on `session_start`, so it applies to
 * sessions started (or reloaded) afterwards.
 */
export function mcpEffectiveAutoEnableCodemode(data: Pick<McpResponse, "files" | "project">): McpAutoEnableCodemode {
  const project = data.files.find((file) => file.scope === "project");
  if (project?.autoEnableCodemode !== undefined && mcpProjectServersLoad(data.project)) {
    return project.autoEnableCodemode ? { value: true, path: project.path } : { value: false, path: project.path };
  }
  const global = data.files.find((file) => file.scope === "global");
  if (global?.autoEnableCodemode !== undefined) {
    return global.autoEnableCodemode ? { value: true, path: global.path } : { value: false, path: global.path };
  }
  return { value: true };
}

/**
 * The Code mode a session started now gets in the panel's context: what the
 * project's settings decide, where they decide it (`projectOverride`), else
 * the global choice; undefined when the global settings cannot be read.
 */
export function mcpEffectiveCodemodePreference(codemode: McpCodemodeInfo): McpCodemodePreference | undefined {
  return codemode.projectOverride?.preference ?? codemode.preference;
}

/**
 * Why the tools of a server with `codemode` exposure, which only Code mode
 * scripts call, may not be callable, most decisive first:
 * the sandbox cannot run (the MCP host then offers them through tool search),
 * `-builtin:codemode` registers no codemode tool (the host keeps their
 * exposure, so only an active tool search reaches them), or Automatic with
 * `autoEnableCodemode: false`, under which the MCP extension never turns Code
 * mode on. Automatic is the effective choice, so a project whose settings
 * start its sessions with Code mode on needs no warning, and one that starts
 * them without it does. Undefined when a session turns Code mode on for them.
 */
export function mcpCodemodeReachNotice(codemode: McpCodemodeInfo, autoEnable: McpAutoEnableCodemode): McpNoticeText | undefined {
  if (codemode.sandbox.state === "unavailable") return { key: "mcp.exposure.sandboxUnavailable" };
  if (codemode.builtinDisabled) return { key: "mcp.exposure.builtinDisabled" };
  if (!autoEnable.value && mcpEffectiveCodemodePreference(codemode) !== "always") {
    return { key: "mcp.exposure.autoEnableOff", params: { path: autoEnable.path } };
  }
  return undefined;
}

/**
 * Why the tools of a server with `exposure` may not be callable, for the
 * exposure the row shows: the Code mode cases of `mcpCodemodeReachNotice()`
 * for `codemode`, and for `deferred`, tool search
 * turned off by `-builtin:tool-search`, which leaves those tools to Code mode
 * scripts alone. Undefined when a session reaches them.
 */
export function mcpExposureReachNotice(
  exposure: NonNullable<McpServerInfo["exposure"]>,
  data: Pick<McpResponse, "codemode" | "toolSearchDisabled">,
  autoEnable: McpAutoEnableCodemode,
): McpNoticeText | undefined {
  if (exposure === "codemode") return mcpCodemodeReachNotice(data.codemode, autoEnable);
  if (exposure !== "deferred" || !data.toolSearchDisabled) return undefined;
  const path = data.toolSearchDisabled.settingsPath;
  return path ? { key: "mcp.exposure.toolSearchDisabled", params: { path } } : { key: "mcp.exposure.toolSearchDisabledUnknown" };
}

/**
 * The warning under the choice when Automatic is in effect and the file
 * setting keeps it from ever turning Code mode on: the global Automatic, or a
 * project's settings that start its sessions without Code mode.
 */
export function mcpCodemodeAutomaticNotice(codemode: McpCodemodeInfo, autoEnable: McpAutoEnableCodemode): McpNoticeText | undefined {
  if (mcpEffectiveCodemodePreference(codemode) !== "automatic" || autoEnable.value) return undefined;
  return { key: "mcp.codemode.autoEnableOff", params: { path: autoEnable.path } };
}

/**
 * Why Always on cannot be chosen, shown under the switch: no session can
 * offer Code mode, because its sandbox failed the self-test (checked first,
 * as nothing in Settings fixes it) or the global `extensions` turn it off
 * (`-builtin:codemode`). Always on writes the global `defaultTools`, which
 * every project's sessions read, so only the global settings count: a trusted
 * project that turns Code mode off for its own sessions leaves Always on
 * working everywhere else (`mcpCodemodeBuiltinNotice()` says so), and one that
 * turns it back on does not make the global choice work elsewhere. Whether
 * the switch is offered never depends on which project Settings was opened
 * from. A sandbox nobody has checked yet leaves it available; the Sandbox
 * line says so.
 */
export function mcpCodemodeAlwaysUnavailableNotice(codemode: McpCodemodeInfo): McpNoticeText | undefined {
  if (codemode.sandbox.state === "unavailable") return { key: "mcp.codemode.alwaysUnavailable.sandbox" };
  if (!codemode.globalBuiltinSettingsPath) return undefined;
  return { key: "mcp.codemode.alwaysUnavailable.builtin", params: { path: codemode.globalBuiltinSettingsPath } };
}

/**
 * The Built-in line of the Code mode pane: `-builtin:codemode` turns Code mode
 * off for the sessions the panel describes, naming the file that does. When
 * only the trusted project's own list does it, the line adds that Always on
 * still applies to sessions in other folders, since the switch stays offered.
 */
export function mcpCodemodeBuiltinNotice(codemode: McpCodemodeInfo): McpNoticeText | undefined {
  if (!codemode.builtinDisabled) return undefined;
  const path = codemode.builtinSettingsPath;
  if (!path) return { key: "mcp.codemode.builtinDisabledUnknown" };
  return codemode.globalBuiltinSettingsPath
    ? { key: "mcp.codemode.builtinDisabled", params: { path } }
    : { key: "mcp.codemode.builtinDisabledProject", params: { path } };
}

export const MCP_CODEMODE_PROJECT_OVERRIDE_KEYS: Record<McpCodemodePreference, string> = {
  always: "mcp.codemode.projectOverride.always",
  automatic: "mcp.codemode.projectOverride.automatic",
};

/**
 * That the panel's project decides Code mode for its own sessions through the
 * `defaultTools` of its `.pi/settings.json`, so the global choice does not
 * reach them, naming the file, the way a project-scope refusal of the model
 * default does. Said whether or not it agrees with the global choice: either
 * way, changing the choice changes nothing there.
 */
export function mcpCodemodeProjectOverrideNotice(codemode: McpCodemodeInfo): McpNoticeText | undefined {
  const override = codemode.projectOverride;
  if (!override) return undefined;
  return { key: MCP_CODEMODE_PROJECT_OVERRIDE_KEYS[override.preference], params: { path: override.settingsPath } };
}

/** The overview after a save: the stored preference, and no read error, since the file was just read. */
export function withMcpCodemodePreference(data: McpResponse, preference: McpCodemodePreference): McpResponse {
  const codemode: McpCodemodeInfo = { ...data.codemode, preference };
  delete codemode.preferenceError;
  return { ...data, codemode };
}

export const MCP_CODEMODE_MODE_KEYS: Record<CodemodeMode, string> = {
  on: "mcp.codemode.toolMode.on",
  only: "mcp.codemode.toolMode.only",
};

export const MCP_CODEMODE_MODE_DESCRIPTION_KEYS: Record<CodemodeMode, string> = {
  on: "mcp.codemode.toolMode.onDescription",
  only: "mcp.codemode.toolMode.onlyDescription",
};

const MCP_CODEMODE_MODE_PROJECT_OVERRIDE_KEYS: Record<CodemodeMode, string> = {
  on: "mcp.codemode.toolMode.projectOverride.on",
  only: "mcp.codemode.toolMode.projectOverride.only",
};

/**
 * Whether choosing `value` changes the global settings: another mode, or
 * either one over a stored value pi reads as "on" without it being a mode,
 * which saving replaces.
 */
export function mcpCodemodeModeChanges(mode: McpCodemodeMode, value: CodemodeMode): boolean {
  return value !== mode.value || mode.invalid !== undefined;
}

/**
 * The lines under the mode switch: a global value pi reads as "on" without it
 * being a mode; a trusted project whose settings give its sessions their own
 * mode (said whether or not it agrees, as for the Code mode choice); and,
 * when sessions get "only" while Automatic decides when Code mode turns on,
 * that until then the model calls these tools directly. With
 * `autoEnableCodemode: false` Automatic never turns it on, which the choice's
 * own warning says.
 */
export function mcpCodemodeModeNotices(codemode: McpCodemodeInfo): McpNoticeText[] {
  const mode = codemode.mode;
  if (!mode) return [];
  const notices: McpNoticeText[] = [];
  if (mode.invalid !== undefined) {
    notices.push({ key: "mcp.codemode.toolMode.invalid", params: { path: mode.settingsPath, value: mode.invalid } });
  }
  const project = mode.projectOverride;
  if (project) {
    notices.push({ key: MCP_CODEMODE_MODE_PROJECT_OVERRIDE_KEYS[project.value], params: { path: project.settingsPath } });
  }
  if ((project ?? mode).value === "only" && mcpEffectiveCodemodePreference(codemode) === "automatic") {
    notices.push({ key: "mcp.codemode.toolMode.automaticNote" });
  }
  return notices;
}

/** The overview after a mode save: the stored value, keeping the file and the project's own. */
export function withMcpCodemodeMode(data: McpResponse, stored: CodemodeModeSetting): McpResponse {
  const current = data.codemode.mode;
  if (!current) return data;
  const mode: McpCodemodeMode = {
    settingsPath: current.settingsPath,
    ...(current.projectOverride ? { projectOverride: current.projectOverride } : {}),
    ...stored,
  };
  return { ...data, codemode: { ...data.codemode, mode } };
}

/** The overview after a budget save: the stored value, keeping the default, the limit and the project's own. */
export function withMcpCodemodeInlineBudget(data: McpResponse, stored: CodemodeInlineBudgetSetting): McpResponse {
  const current = data.codemode.inlineBudget;
  if (!current) return data;
  const inlineBudget: McpCodemodeInlineBudget = {
    settingsPath: current.settingsPath,
    default: current.default,
    max: current.max,
    ...(current.projectOverride ? { projectOverride: current.projectOverride } : {}),
    ...stored,
  };
  return { ...data, codemode: { ...data.codemode, inlineBudget } };
}

/** The budget field's text for a stored value: empty for pi's default, which the placeholder shows. */
export function mcpInlineBudgetDraftOf(budget: Pick<McpCodemodeInlineBudget, "value">): string {
  return budget.value === undefined ? "" : String(budget.value);
}

/** What the budget field asks to save: a whole number up to `max`, or null (empty) for pi's default. */
export type McpInlineBudgetDraft = { ok: true; value: number | null } | { ok: false };

export function parseMcpInlineBudgetDraft(text: string, max: number): McpInlineBudgetDraft {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  return value <= max ? { ok: true, value } : { ok: false };
}

/**
 * Whether saving the draft changes the global settings: a different budget,
 * or an empty field over a value pi ignores, which saving removes.
 */
export function mcpInlineBudgetDraftChanges(budget: McpCodemodeInlineBudget, draft: McpInlineBudgetDraft): boolean {
  if (!draft.ok) return false;
  if (draft.value === null) return budget.value !== undefined || budget.invalid !== undefined;
  return draft.value !== budget.value;
}

/**
 * The warnings under the budget field: a global value pi ignores, and a
 * trusted project whose settings give its sessions their own budget (said
 * whether or not it agrees, as for the Code mode choice).
 */
export function mcpCodemodeInlineBudgetNotices(budget: McpCodemodeInlineBudget): McpNoticeText[] {
  const notices: McpNoticeText[] = [];
  if (budget.invalid !== undefined) {
    notices.push({
      key: "mcp.codemode.inlineBudget.invalid",
      params: { path: budget.settingsPath, value: budget.invalid, default: String(budget.default) },
    });
  }
  const project = budget.projectOverride;
  if (project) {
    notices.push(project.value !== undefined
      ? { key: "mcp.codemode.inlineBudget.projectOverride", params: { path: project.settingsPath, value: String(project.value) } }
      : { key: "mcp.codemode.inlineBudget.projectOverrideDefault", params: { path: project.settingsPath, default: String(budget.default) } });
  }
  return notices;
}

export type McpCodemodeRowState = "automatic" | "always" | "unavailable" | "unknown";

/**
 * The Code mode row's state: unavailable when no session can offer it (its
 * sandbox failed the self-test, or `-builtin:codemode` turns it off), unknown
 * when the global settings file cannot be read, else the preference.
 */
export function mcpCodemodeRowState(codemode: McpCodemodeInfo): McpCodemodeRowState {
  if (codemode.builtinDisabled || codemode.sandbox.state === "unavailable") return "unavailable";
  return codemode.preference ?? "unknown";
}

export const MCP_CODEMODE_STATE_KEYS: Record<McpCodemodeRowState, string> = {
  automatic: "mcp.codemode.automatic",
  always: "mcp.codemode.always",
  unavailable: "mcp.codemode.unavailable",
  unknown: "i18n.unknown",
};

export function mcpCodemodeTone(state: McpCodemodeRowState): McpStateTone {
  if (state === "unavailable") return "error";
  return state === "unknown" ? "off" : "on";
}
