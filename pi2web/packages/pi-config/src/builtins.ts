// Whether the `extensions` settings switch pi's built-in extensions
// (`builtin:mcp`, `builtin:codemode`, `builtin:tool-search`) on or off, as
// pi's own resolver decides it (T14.5, T6.5/7): the global list, then a
// trusted project's on top. The caller asks the resolver (the control
// process's bridge); this file names where a switch is set. Settings › MCP
// shows it; a subagent without extensions loads built-in MCP explicitly only
// when they leave it on (an explicit `-e builtin:mcp` would override the user's `-builtin:mcp`).
import { globalSettingsPath, projectSettingsPath } from "./settings.ts";

export type BuiltinName = "codemode" | "tool-search" | "mcp";
export interface BuiltinSwitch {
  enabled: boolean;
  settingsPath?: string;
  global?: { enabled: boolean; settingsPath?: string };
}

/** pi's resolved extensions of a folder; `scope` is the settings file that decided (`project` or `user`). */
export type ResolveExtensions = (cwd: string, trusted: boolean) => Promise<readonly { path: string; enabled: boolean; scope: string }[]>;

const BUILTINS = ["codemode", "tool-search", "mcp"] as const;

/** The built-ins as the settings leave them: the global list, then a trusted project's on top. */
export async function builtinSwitches(agentDir: string, cwd: string | undefined, projectTrusted: boolean, resolve: ResolveExtensions): Promise<Record<BuiltinName, BuiltinSwitch>> {
  const project = cwd !== undefined && projectTrusted;
  const paths = { global: globalSettingsPath(agentDir), project: cwd ? projectSettingsPath(cwd) : "" };
  const effective = await resolve(cwd ?? agentDir, project);
  const globalOnly = project ? await resolve(cwd, false) : effective;
  const result = {} as Record<BuiltinName, BuiltinSwitch>;
  for (const name of BUILTINS) {
    const find = (list: typeof effective) => list.find((r) => r.path === `builtin:${name}`);
    const global = find(globalOnly);
    const globalSwitch = global?.enabled === false ? { enabled: false, settingsPath: paths.global } : { enabled: true };
    const own = find(effective);
    const ownSwitch = own?.enabled === false ? { enabled: false, settingsPath: own.scope === "project" ? paths.project : paths.global } : { enabled: true };
    result[name] = project ? { ...ownSwitch, global: globalSwitch } : ownSwitch;
  }
  return result;
}
