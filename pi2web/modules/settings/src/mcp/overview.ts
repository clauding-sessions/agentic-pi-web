// Everything Settings › MCP shows, from files only (Pi Web's
// readMcpOverview()): whether pi's built-in MCP, Code mode and tool search are
// switched on in the `extensions` settings, the Code mode choices, the servers
// of both files with the last known status of each, and the project's trust.
// A project nobody trusts is listed too, with the commands its entries would
// run: that is what someone checks before trusting it.
import { matchesGlob } from "node:path";
import type { FileScope } from "@pi2web/files";
import { globalSettingsPath, projectSettingsPath, readSettingsFile, TrustStore, type TrustStatus } from "@pi2web/pi-config";
import type { CodemodeSandboxStatus, McpCodemodeInfo, McpProjectInfo, McpResponse } from "@pi2web/shared/mcp-api-responses";
import { CODEMODE_INLINE_BUDGET_DEFAULT, CODEMODE_INLINE_BUDGET_MAX, readCodemodeGlobal, readProjectCodemode } from "../codemode-settings.ts";
import { describeConfigs } from "./describe.ts";
import { withMcpStatuses } from "./status.ts";
import { freshFolderTrustBreadth, hasTrustRelevantEntries } from "./trust-fresh.ts";

type BuiltinName = "codemode" | "tool-search" | "mcp";
interface BuiltinSwitch {
  enabled: boolean;
  settingsPath?: string;
  global?: { enabled: boolean; settingsPath?: string };
}

const matches = (target: string, pattern: string) => {
  try {
    return target === pattern || matchesGlob(target, pattern);
  } catch {
    return false;
  }
};

/** One `extensions` list's say on `builtin:<name>`: `!glob` off, `+path` on, `-path` off, in pi's order; undefined when it says nothing. */
function listSays(list: readonly string[], name: BuiltinName): boolean | undefined {
  const target = `builtin:${name}`;
  let said: boolean | undefined;
  if (list.some((e) => e.startsWith("!") && matches(target, e.slice(1)))) said = false;
  if (list.includes(`+${target}`)) said = true;
  if (list.includes(`-${target}`)) said = false;
  return said;
}

const extensionsOf = (settings: Record<string, unknown>) => (Array.isArray(settings.extensions) ? settings.extensions.filter((e): e is string => typeof e === "string") : []);

/** The built-ins as the settings leave them: the global list, then a trusted project's on top. */
async function builtinSwitches(agentDir: string, cwd: string | undefined, projectTrusted: boolean): Promise<Record<BuiltinName, BuiltinSwitch>> {
  const paths = { global: globalSettingsPath(agentDir), project: cwd ? projectSettingsPath(cwd) : "" };
  const global = extensionsOf(await readSettingsFile(paths.global).catch(() => ({})));
  const project = cwd && projectTrusted ? extensionsOf(await readSettingsFile(paths.project).catch(() => ({}))) : undefined;
  const result = {} as Record<BuiltinName, BuiltinSwitch>;
  for (const name of ["codemode", "tool-search", "mcp"] as const) {
    const globalSays = listSays(global, name);
    const globalSwitch = globalSays === false ? { enabled: false, settingsPath: paths.global } : { enabled: true };
    const projectSays = project ? listSays(project, name) : undefined;
    const own = projectSays === undefined ? globalSwitch : projectSays ? { enabled: true } : { enabled: false, settingsPath: paths.project };
    result[name] = project ? { ...own, global: globalSwitch } : own;
  }
  return result;
}

async function codemodeInfo(agentDir: string, codemode: BuiltinSwitch, trustedCwd: string | undefined): Promise<McpCodemodeInfo> {
  // Pi2Web runs no codemode sandbox of its own to self-test; pi does that in each session.
  const sandbox: CodemodeSandboxStatus = { state: "not-checked" };
  const info: McpCodemodeInfo = { sandbox, builtinDisabled: !codemode.enabled };
  if (codemode.settingsPath) info.builtinSettingsPath = codemode.settingsPath;
  const globalSwitch = codemode.global ?? codemode;
  if (!globalSwitch.enabled) info.globalBuiltinSettingsPath = globalSwitch.settingsPath ?? globalSettingsPath(agentDir);
  const settingsPath = globalSettingsPath(agentDir);
  try {
    const global = await readCodemodeGlobal(agentDir);
    if (global.preference) info.preference = global.preference;
    if (global.preferenceError) info.preferenceError = global.preferenceError;
    info.mode = { ...global.mode, settingsPath };
    info.inlineBudget = { ...global.inlineBudget, settingsPath, default: CODEMODE_INLINE_BUDGET_DEFAULT, max: CODEMODE_INLINE_BUDGET_MAX };
  } catch (error) {
    const message = error instanceof Error ? error.message : "settings.json cannot be read";
    [info.preferenceError, info.modeError, info.inlineBudgetError] = [message, message, message];
  }
  if (trustedCwd) {
    const project = await readProjectCodemode(trustedCwd);
    if (project.preference) info.projectOverride = { settingsPath: project.settingsPath, preference: project.preference };
    if (project.mode && info.mode) info.mode.projectOverride = { ...project.mode, settingsPath: project.settingsPath };
    if (project.inlineBudget && info.inlineBudget) info.inlineBudget.projectOverride = { ...project.inlineBudget, settingsPath: project.settingsPath };
  }
  return info;
}

export interface McpOverviewOptions {
  agentDir: string;
  home: string;
  project?: { cwd: string; scope: FileScope };
}

export async function readMcpOverview(options: McpOverviewOptions): Promise<McpResponse> {
  const { agentDir, home, project } = options;
  const store = new TrustStore(agentDir);
  let projectInfo: McpProjectInfo | undefined;
  let trust: TrustStatus | undefined;
  if (project) {
    projectInfo = { cwd: project.cwd };
    try {
      trust = await store.status(project.cwd, home);
      projectInfo.trust = trust;
    } catch (error) {
      projectInfo.trustError = error instanceof Error ? error.message : "trust.json cannot be read";
    }
    // A fresh folder: adding a project server trusts it in the same step, unless that would trust too much.
    if (trust && !trust.requiresTrust && trust.decision === null && trust.decisionError === undefined) {
      const breadth = await freshFolderTrustBreadth(project.cwd, { agentDir, home, knownFolders: await project.scope.roots(), store });
      projectInfo.trustFolder = breadth
        ? { allowed: false, reason: "trust-too-broad", breadth }
        : (await hasTrustRelevantEntries(project.cwd, home))
          ? { allowed: false, reason: "folder-not-fresh" }
          : { allowed: true };
    }
  }
  const projectSettingsLoad = trust?.trusted === true;
  const switches = await builtinSwitches(agentDir, project?.cwd, projectSettingsLoad);
  const { files, described } = await describeConfigs({ agentDir, ...(project ? { project } : {}), projectUntrusted: trust?.decision !== true });
  const listedFiles = files.filter((f) => !f.problems.some((p) => p.reason !== "auto-enable-codemode-invalid"));
  const mcp = switches.mcp;
  return {
    mcp: mcp.enabled ? { available: true } : { available: false, reason: "builtin-disabled", error: "the extensions setting turns builtin:mcp off", ...(mcp.settingsPath ? { settingsPath: mcp.settingsPath } : {}) },
    codemode: await codemodeInfo(agentDir, switches.codemode, project && projectSettingsLoad ? project.cwd : undefined),
    files,
    servers: withMcpStatuses(described.map((d) => d.info), listedFiles),
    ...(switches["tool-search"].enabled ? {} : { toolSearchDisabled: switches["tool-search"].settingsPath ? { settingsPath: switches["tool-search"].settingsPath } : {} }),
    ...(projectInfo ? { project: projectInfo } : {}),
  };
}
