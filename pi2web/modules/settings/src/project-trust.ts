// GET /api/project-trust?cwd= the folder's trust and what its `.pi/mcp.json`
// declares (read as Settings › MCP reads it, mcp/describe.ts); POST { cwd } trusts it in pi's own store (@pi2web/pi-config, trust.ts) and
// stops the folder's pi processes, which load the project's resources when
// they start again. Refusals are `{ error, reason }`, the reasons the dialog
// translates.
import { realpath, stat } from "node:fs/promises";
import { z } from "zod";
import { isWithin, localFileScope, type FileScope } from "@pi2web/files";
import { readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";
import { readProjectMcpListing } from "./mcp/describe.ts";
import { TrustStore, TrustUnreadableError, canonical } from "@pi2web/pi-config";

const CwdField = z.string().max(4096);
type Refusal = { status: 400 | 403 | 409 | 500; reason: string; error: string };

/** Absolute, in the file scope as given, then a folder (Settings › MCP's check). */
async function checkCwd(scope: FileScope, value: string | undefined): Promise<{ cwd: string } | Refusal> {
  if (!value || !value.startsWith("/") || value.includes("\0")) return { status: 400, reason: "cwd-invalid", error: "cwd must be an absolute path" };
  if (!(await scope.allows(value))) return { status: 403, reason: "cwd-denied", error: "Access denied" };
  if (!(await stat(value)).isDirectory()) return { status: 400, reason: "cwd-not-directory", error: "Not a folder" };
  return { cwd: value };
}

const refuse = (c: { json(body: unknown, status: number): Response }, r: Refusal) => c.json({ error: r.error, reason: r.reason }, r.status);

export function projectTrustRoutes(app: App, ctx: ServerContext): void {
  const catalog = SessionCatalog.shared(ctx.config);
  const scope = localFileScope({
    stateDir: ctx.config.stateDir,
    sessions: () => catalog.list({ allowStale: true }),
    runningCwds: () => ctx.processes.sessions().map((p) => p.cwd),
  });
  const store = new TrustStore(ctx.config.piAgentDir);

  app.get("/api/project-trust", async (c) => {
    c.header("Cache-Control", "no-store");
    const checked = await checkCwd(scope, readQuery(c, z.object({ cwd: CwdField.optional() })).cwd);
    if ("status" in checked) return refuse(c, checked);
    // Listed whatever the store says: the dialog shows it even when the status is unknown.
    const decision = await store.status(checked.cwd, ctx.config.home).then((s) => s.decision === true, () => false);
    const listing = await readProjectMcpListing(ctx.config.piAgentDir, checked.cwd, scope, decision).catch(() => ({ mcpServers: [], mcpError: "The project's MCP file could not be listed" }));
    try {
      return c.json({ ...(await store.status(checked.cwd, ctx.config.home)), ...listing });
    } catch (error) {
      if (!(error instanceof TrustUnreadableError)) throw error;
      return c.json({ error: error.message, reason: "trust-unreadable", ...listing }, 500);
    }
  });

  app.post("/api/project-trust", async (c) => {
    const body = await readJson(c, z.object({ cwd: CwdField }));
    const checked = await checkCwd(scope, body.cwd);
    if ("status" in checked) return refuse(c, checked);
    const { cwd } = checked;
    try {
      const current = await store.status(cwd, ctx.config.home);
      if (!current.requiresTrust) return refuse(c, { status: 409, reason: "trust-not-required", error: "This project has no resources that require trust" });
      // Its sessions start again to load the project's resources: never in the middle of a run.
      const folder = canonical(cwd);
      const affected = [];
      for (const proc of ctx.processes.sessions()) {
        if (isWithin(await realpath(proc.cwd).catch(() => proc.cwd), folder)) affected.push(proc);
      }
      if (affected.some((p) => p.busy)) {
        return refuse(c, { status: 409, reason: "session-busy", error: "Wait for the active session to finish before trusting this project" });
      }
      const decisionPath = await store.trust(cwd);
      await Promise.all(affected.map((p) => ctx.processes.close(p.sessionId)));
      return c.json({ requiresTrust: true, trusted: true, decision: true, decisionPath, inherited: false });
    } catch (error) {
      if (!(error instanceof TrustUnreadableError)) throw error;
      return refuse(c, { status: 409, reason: "trust-unreadable", error: error.message });
    }
  });
}
