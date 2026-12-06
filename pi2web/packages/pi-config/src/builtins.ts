// Whether the `extensions` settings switch pi's built-in extensions
// (`builtin:mcp`, `builtin:codemode`, `builtin:tool-search`) on or off: the
// global list, then a trusted project's on top. Settings › MCP shows it; a
// subagent without extensions loads built-in MCP explicitly only when they
// leave it on (an explicit `-e builtin:mcp` would override the user's `-builtin:mcp`).
import { matchesGlob } from "node:path";
import { globalSettingsPath, projectSettingsPath, readSettingsFile } from "./settings.ts";

export type BuiltinName = "codemode" | "tool-search" | "mcp";
export interface BuiltinSwitch {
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
export async function builtinSwitches(agentDir: string, cwd: string | undefined, projectTrusted: boolean): Promise<Record<BuiltinName, BuiltinSwitch>> {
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
