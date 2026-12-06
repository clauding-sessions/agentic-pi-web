// Everything Settings › MCP shows, from files and pi's resolver (Pi Web's
// readMcpOverview()): whether pi's built-in MCP, Code mode and tool search are
// switched on in the `extensions` settings (as pi's resolver decides, T6.5/7), the Code mode choices, the servers
// of both files with the last known status of each, and the project's trust.
// A project nobody trusts is listed too, with the commands its entries would
// run: that is what someone checks before trusting it.
import type { FileScope } from "@pi2web/files";
import { builtinSwitches, globalSettingsPath, TrustStore, type BuiltinName, type BuiltinSwitch, type ResolveExtensions, type TrustStatus } from "@pi2web/pi-config";
import type { CodemodeSandboxStatus, McpCodemodeInfo, McpProjectInfo, McpResponse } from "@pi2web/shared/mcp-api-responses";
import { CODEMODE_INLINE_BUDGET_DEFAULT, CODEMODE_INLINE_BUDGET_MAX, readCodemodeGlobal, readProjectCodemode } from "../codemode-settings.ts";
import { describeConfigs } from "./describe.ts";
import { withMcpStatuses } from "./status.ts";
import { freshFolderTrustBreadth, hasTrustRelevantEntries } from "./trust-fresh.ts";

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
  /** pi's resolver, which says how the `extensions` settings switch the built-ins. */
  resolve: ResolveExtensions;
}

/** Without pi's resolver the switches are unknown: shown as on, with built-in MCP said to be unavailable. */
const UNKNOWN_SWITCHES: Record<BuiltinName, BuiltinSwitch> = { codemode: { enabled: true }, "tool-search": { enabled: true }, mcp: { enabled: true } };

export async function readMcpOverview(options: McpOverviewOptions): Promise<McpResponse> {
  const { agentDir, home, project, resolve } = options;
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
  const switches = await builtinSwitches(agentDir, project?.cwd, projectSettingsLoad, resolve).catch(() => undefined);
  const { files, described } = await describeConfigs({ agentDir, ...(project ? { project } : {}), projectUntrusted: trust?.decision !== true });
  const listedFiles = files.filter((f) => !f.problems.some((p) => p.reason !== "auto-enable-codemode-invalid"));
  const { mcp, codemode, "tool-search": toolSearch } = switches ?? UNKNOWN_SWITCHES;
  return {
    mcp: !switches
      ? { available: false, reason: "internals-unavailable", error: "pi's resolver did not answer: its bridge is not connected" }
      : mcp.enabled
        ? { available: true }
        : { available: false, reason: "builtin-disabled", error: "the extensions setting turns builtin:mcp off", ...(mcp.settingsPath ? { settingsPath: mcp.settingsPath } : {}) },
    codemode: await codemodeInfo(agentDir, codemode, project && projectSettingsLoad ? project.cwd : undefined),
    files,
    servers: withMcpStatuses(described.map((d) => d.info), listedFiles),
    ...(toolSearch.enabled ? {} : { toolSearchDisabled: toolSearch.settingsPath ? { settingsPath: toolSearch.settingsPath } : {} }),
    ...(projectInfo ? { project: projectInfo } : {}),
  };
}
