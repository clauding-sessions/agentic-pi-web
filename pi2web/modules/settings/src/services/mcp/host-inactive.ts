// Whether an open session connects MCP servers some other way (T6.5/1): its
// `/mcp` command, as pi lists it (`get_commands`), comes from an extension
// instead of pi's built-in MCP extension. That extension may read mcp.json and
// connect the servers its own way, so the panel says so. The session in the
// panel's folder counts first, else the one started last. Remote sessions are
// not asked; a session that does not answer in time counts as not inactive.
import { getCommands } from "@pi2web/pi-rpc";
import type { ServerContext, SessionProcess } from "@pi2web/server";
import type { McpHostInactiveInfo } from "@pi2web/shared/mcp-api-responses";
import { isRecord } from "@pi2web/shared/is-record";

const ASK_TIMEOUT_MS = 2_000;

async function owner(proc: SessionProcess): Promise<string | undefined> {
  const commands = await getCommands(proc.client, { timeoutMs: ASK_TIMEOUT_MS }).catch(() => []);
  const mcp = commands.find((command) => command.name === "mcp");
  const info = isRecord(mcp?.sourceInfo) ? mcp.sourceInfo : undefined;
  if (!info || info.source === "builtin") return undefined;
  return typeof info.path === "string" ? info.path : typeof info.source === "string" ? info.source : undefined;
}

/** The open session whose `/mcp` is another extension's, the panel's folder first; undefined when there is none. */
export async function mcpHostInactive(ctx: ServerContext, cwd: string | undefined): Promise<McpHostInactiveInfo | undefined> {
  const open = ctx.processes.sessions().filter((proc) => proc.sessionId !== "control" && !proc.remote);
  const ordered = [...open.filter((proc) => proc.cwd === cwd), ...open.filter((proc) => proc.cwd !== cwd).sort((a, b) => b.startedAt - a.startedAt)];
  const owners = await Promise.all(ordered.map(owner));
  const index = owners.findIndex((found) => found !== undefined);
  const proc = ordered[index];
  const found = owners[index];
  return proc && found ? { owner: found, cwd: proc.cwd, updatedAt: Date.now() } : undefined;
}
