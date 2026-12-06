// Which tools run outside a session's sandbox (T8.1/1): the sandbox holds
// pi's own bash and file tools; another extension's tools and MCP servers
// (pi's MCP extension connects them) run in pi's process or their own, with
// the user's full rights. Pi2Web's own tools (the bridge's) and pi's other
// built-ins (Code mode, tool search) are not among them: Code mode's nested
// calls are checked one by one.
import type { ExtensionApi } from "./pi-api.ts";

/** Whether `toolName` runs outside the sandbox; `ownPath` is the bridge's file. */
export function runsOutsideSandbox(pi: Pick<ExtensionApi, "getAllTools">, toolName: string, ownPath: string): boolean {
  if (toolName === "mcp" || toolName.startsWith("mcp__")) return true;
  const source = pi.getAllTools().find((tool) => tool.name === toolName)?.sourceInfo;
  return source !== undefined && source.source !== "builtin" && source.source !== "sdk" && source.path !== ownPath;
}
