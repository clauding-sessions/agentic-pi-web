// Sign out of an MCP server through pi's own `pi mcp logout`, which removes
// the server's tokens and client registration from mcp-auth.json. The URL is
// the entry's in its file, never the browser's; a project entry is a
// repository's, so its folder must be trusted. A project override signs out
// as the global server it changes (same name, same URL).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerContext } from "@pi2web/server";
import type { McpScope } from "@pi2web/shared/mcp-api-types";
import { isRecord } from "@pi2web/shared/is-record";
import { readMcpServerDefinition, readMcpServerEntry } from "./describe.ts";
import { mcpOAuthUrl } from "./files.ts";
import { projectTrustRefusal, Refusal, type McpProject } from "./request.ts";
import { forgetMcpEntryStatuses } from "./status.ts";

/** Where pi runs for a server: the project (`-l`) for a project's own entry, else an empty folder (no project file read). */
export async function piMcpPlace(scope: McpScope, override: boolean, project: McpProject | undefined): Promise<{ cwd: string; local: boolean; cleanup: () => Promise<void> }> {
  if (scope === "project" && !override && project) return { cwd: project.cwd, local: true, cleanup: async () => {} };
  const cwd = await mkdtemp(join(tmpdir(), "p2w-mcp-cwd-"));
  return { cwd, local: false, cleanup: () => rm(cwd, { recursive: true, force: true }) };
}

/** Whether anything was stored; a Refusal when the entry cannot be signed out of. */
export async function signOutMcpServer(ctx: ServerContext, options: { scope: McpScope; name: string; project?: McpProject }): Promise<boolean | Refusal> {
  const { piAgentDir: agentDir, home } = ctx.config;
  const { scope, name, project } = options;
  if (scope === "project") {
    if (!project) return new Refusal(400, "invalid-request", "A project server needs the project's cwd");
    const refused = await projectTrustRefusal(project.cwd, agentDir, home, "The project is not trusted, so its .pi/mcp.json is not changed");
    if (refused) return refused;
  }
  const read = await readMcpServerEntry({ agentDir, scope, name, ...(project ? { project } : {}) });
  if (!read.ok) {
    const params = { path: read.path, ...(read.reason === "server-missing" ? { name } : {}) };
    return read.reason === "unreadable" ? new Refusal(500, "internal", read.error, params) : new Refusal(409, read.reason, read.error, params);
  }
  if (!isRecord(read.value)) return new Refusal(409, "entry-not-object", `${read.sourcePath} defines MCP server "${name}" as something other than an object`, { name });
  const listed = await readMcpServerDefinition({ agentDir, scope, name, ...(project ? { project } : {}) });
  if (!listed?.config) return new Refusal(409, "server-invalid", listed?.info.invalidError ?? `MCP server "${name}" cannot be read`, { name });
  if (mcpOAuthUrl(listed.config) === undefined) return new Refusal(409, "sign-in-not-oauth", `MCP server "${name}" does not use OAuth: only an HTTP server without an Authorization header does`, { name });
  const place = await piMcpPlace(scope, listed.info.override !== undefined, project);
  try {
    const run = await ctx.processes.cli(["mcp", "logout", name, ...(place.local ? ["-l"] : [])], { cwd: place.cwd, timeoutMs: 30_000, env: { FORCE_COLOR: "0", NO_COLOR: "1" } });
    if (run.code !== 0) return new Refusal(500, "internal", run.stderr.split("\n").find((l) => l.trim())?.slice(0, 300) ?? "pi could not sign out");
    forgetMcpEntryStatuses({ scope, sourcePath: read.sourcePath, name });
    return /Signed out of MCP server/.test(run.stdout);
  } catch {
    return new Refusal(500, "internal", "pi could not sign out");
  } finally {
    await place.cleanup();
  }
}
