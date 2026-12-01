// GET/POST /api/project-trust. The status comes from pi's files
// (trust-status.ts); trusting is pi's own: a one-off pi answers its
// `project_trust` event and writes trust.json (packages/server, pi-once.ts).
// Pi2Web never writes that file. Afterwards the folder's sessions stop, so
// their next start loads the project's resources (PLAN §8 E21).
import { realpath, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "hono";
import type { FileAccess } from "@pi2web/files";
import { readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { TrustBody, TrustQuery } from "./schemas.ts";
import { TrustFileError, projectTrustStatus } from "./trust-status.ts";

/** Refusals carry `{ error, reason }`: the dialog translates the reason. */
const refuse = (c: Context, status: 400 | 403 | 409 | 500, reason: string, error: string) => c.json({ error, reason }, status);

/** The project's `.pi/mcp.json` as the dialog lists it. Reading its entries comes with Settings › MCP (T6.5). */
function mcpListing(cwd: string) {
  const path = join(cwd, ".pi", "mcp.json");
  const exists = existsSync(path);
  const mcpFile = { scope: "project" as const, path, exists, problems: [] };
  return exists ? { mcpFile, mcpServers: [], mcpError: "Listing the project's MCP servers is not available yet" } : { mcpFile, mcpServers: [] };
}

export function trustRoutes(app: App, ctx: ServerContext, access: FileAccess): void {
  const { piAgentDir: agentDir, home } = ctx.config;

  /** Absolute, inside the allow-list after resolving links, a folder. */
  const folder = async (c: Context, cwd: string): Promise<Response | undefined> => {
    if (!(await access.allowsExisting(cwd))) return refuse(c, 403, "cwd-denied", "Access denied");
    if (!(await stat(cwd).then((s) => s.isDirectory(), () => false))) return refuse(c, 400, "cwd-not-directory", "cwd must be a directory");
    return undefined;
  };

  app.get("/api/project-trust", async (c) => {
    const { cwd } = readQuery(c, TrustQuery);
    const refused = await folder(c, cwd);
    if (refused) return refused;
    const listing = mcpListing(cwd);
    try {
      return c.json({ ...(await projectTrustStatus(cwd, agentDir, home)), ...listing });
    } catch (error) {
      if (!(error instanceof TrustFileError)) throw error;
      return c.json({ error: error.message, reason: "trust-unreadable", ...listing }, 500);
    }
  });

  app.post("/api/project-trust", async (c) => {
    const { cwd } = await readJson(c, TrustBody);
    const refused = await folder(c, cwd);
    if (refused) return refused;
    const before = await projectTrustStatus(cwd, agentDir, home).catch(() => undefined);
    if (!before) return refuse(c, 500, "trust-unreadable", "trust.json cannot be read");
    if (!before.requiresTrust) return refuse(c, 409, "trust-not-required", "This project has no resources that require trust");
    const real = await realpath(cwd);
    const inFolder = await Promise.all(ctx.processes.sessions().map(async (p) => ((await realpath(p.cwd).catch(() => p.cwd)) === real ? p : undefined)));
    const sessions = inFolder.filter((p) => p !== undefined);
    if (sessions.some((p) => p.busy)) return refuse(c, 409, "session-busy", "Wait for the active session to finish before trusting this project");
    if (!before.trusted) {
      try {
        await ctx.processes.trustProject(real);
      } catch (error) {
        ctx.log.error("Saving project trust failed", error);
      }
    }
    const after = await projectTrustStatus(cwd, agentDir, home).catch(() => undefined);
    if (!after?.trusted) return refuse(c, 500, "internal", "pi did not save the trust decision");
    // Their next start loads what trust allows.
    await Promise.all(sessions.map((p) => ctx.processes.close(p.sessionId)));
    return c.json(after);
  });
}
