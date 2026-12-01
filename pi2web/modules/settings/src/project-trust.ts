// GET /api/project-trust?cwd= — whether the folder needs pi's project trust,
// and the decision that answers it. POST { cwd } — trust it, as pi's `/trust`
// would (packages/pi-config). Afterwards the folder's pi processes stop, so
// the next use starts pi with the project's resources. Refusals carry
// `{ error, reason }`; the trust dialog translates the reason.
import { existsSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { sessionFileRoots } from "@pi2web/file-access";
import { ProjectTrust, TrustStoreError } from "@pi2web/pi-config";
import { readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";

const CwdValue = z.string().max(4096).optional();
const refuse = (c: Context, status: ContentfulStatusCode, reason: string, error: string) => c.json({ error, reason }, status);

/**
 * What the dialog lists of the project's `.pi/mcp.json`. The listing of its
 * servers (masked, as Settings › MCP shows them) comes with T6.5; until then
 * an existing file is named with a note, so nobody trusts it unseen.
 */
async function mcpListing(cwd: string) {
  const path = join(cwd, ".pi", "mcp.json");
  const exists = await lstat(path).then(() => true, () => false);
  const mcpFile = { scope: "project" as const, path, exists, problems: [] };
  return exists
    ? { mcpFile, mcpServers: [], mcpError: "Pi2Web does not list this file's servers yet; read .pi/mcp.json before trusting the project." }
    : { mcpFile, mcpServers: [] };
}

export function projectTrustRoutes(app: App, ctx: ServerContext): void {
  const roots = sessionFileRoots(ctx);
  const trust = new ProjectTrust(ctx.config.piAgentDir, ctx.config.home);

  /** Absolute, inside the allowed folders, a folder; else the refusal. */
  const folder = async (c: Context, value: string | undefined): Promise<string | Response> => {
    if (!value?.trim() || !value.startsWith("/")) return refuse(c, 400, "cwd-invalid", "cwd must be an absolute path");
    const real = await roots.locate(value);
    if (real === undefined) return refuse(c, 403, "cwd-denied", "Access denied");
    if (!existsSync(real) || !(await lstat(real)).isDirectory()) return refuse(c, 400, "cwd-not-directory", "cwd must be a directory");
    return value;
  };

  app.get("/api/project-trust", async (c) => {
    const { cwd: value } = readQuery(c, z.object({ cwd: CwdValue }));
    const cwd = await folder(c, value);
    if (typeof cwd !== "string") return cwd;
    const listing = await mcpListing(cwd);
    try {
      return c.json({ ...(await trust.status(cwd)), ...listing });
    } catch (error) {
      if (!(error instanceof TrustStoreError)) throw error;
      // The listing still comes along: the dialog shows it while saying why the status is unknown.
      return c.json({ error: error.message, reason: "trust-unreadable", ...listing }, 500);
    }
  });

  app.post("/api/project-trust", async (c) => {
    const { cwd: value } = await readJson(c, z.object({ cwd: CwdValue }));
    const cwd = await folder(c, value);
    if (typeof cwd !== "string") return cwd;
    try {
      const current = await trust.status(cwd);
      if (!current.requiresTrust) return refuse(c, 409, "trust-not-required", "This project has no resources that require trust");
      // Its pi processes restart to load the project; a running one would lose its run.
      const processes = ctx.processes.sessions().filter((p) => p.cwd === cwd);
      if (processes.some((p) => p.busy)) return refuse(c, 409, "session-busy", "Wait for the active session to finish before trusting this project");
      await trust.set(cwd, true);
      await Promise.all(processes.map((p) => ctx.processes.close(p.sessionId)));
      return c.json(await trust.status(cwd));
    } catch (error) {
      if (error instanceof TrustStoreError) return refuse(c, 500, "trust-unreadable", error.message);
      throw error;
    }
  });
}
