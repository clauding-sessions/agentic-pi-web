// Global workflow settings and $vars, health, backup, prune, audit log,
// plugins and insights (08 §5–6):
//   GET/PUT /api/workflows/settings · GET/PUT /api/workflows/variables
//   GET     /api/workflows/health     no login: only { status }
//   POST    /api/workflows/backup     { target, binary? } · POST /api/workflows/prune
//   GET     /api/workflows/audit      ?action=&workflowId=&before=&limit=
//   GET/POST /api/workflows/plugins · GET /api/workflows/insights ?from=&to=&workflowId=&tests=1
import { readJson, readQuery, type App } from "@pi2web/server";
import { z } from "zod";
import { AuditQuery, BackupBody, InsightsQuery, VariablesBody } from "../models/schemas.ts";
import type { WorkflowAdmin } from "../services/workflow-admin.ts";
import { handled } from "./http.ts";

/** Any settings object: the repository keeps the known keys and normalizes their values. */
const SettingsBody = z.record(z.string(), z.unknown());

export function adminRoutes(app: App, admin: WorkflowAdmin): void {
  app.get(
    "/api/workflows/settings",
    handled((c) => c.json(admin.settings())),
  );

  app.put(
    "/api/workflows/settings",
    handled(async (c) => c.json(admin.updateSettings(await readJson(c, SettingsBody)))),
  );

  app.get(
    "/api/workflows/variables",
    handled((c) => c.json({ items: admin.variables() })),
  );

  app.put(
    "/api/workflows/variables",
    handled(async (c) => c.json({ items: admin.replaceVariables((await readJson(c, VariablesBody)).items) })),
  );

  // Reachable without login (Docker health checks): an anonymous caller gets only { status }.
  app.get("/api/workflows/health", (c) => {
    const status = admin.status();
    const httpStatus = status === "ready" || status === "passive" ? 200 : 503;
    if (!c.get("authenticated") || (status !== "ready" && status !== "passive" && status !== "starting")) return c.json({ status }, httpStatus);
    return c.json({ status, ...admin.healthDetails() }, httpStatus);
  });

  app.post(
    "/api/workflows/backup",
    handled(async (c) => {
      const body = await readJson(c, BackupBody);
      return c.json({ manifest: await admin.backup(body.target, body.binary !== false) });
    }),
  );

  app.post(
    "/api/workflows/prune",
    handled(async (c) => c.json(await admin.prune())),
  );

  app.get(
    "/api/workflows/audit",
    handled((c) => c.json({ items: admin.auditEntries(readQuery(c, AuditQuery)) })),
  );

  app.get(
    "/api/workflows/plugins",
    handled(async (c) => c.json(await admin.plugins(false))),
  );

  app.post(
    "/api/workflows/plugins",
    handled(async (c) => c.json(await admin.plugins(true))),
  );

  app.get(
    "/api/workflows/insights",
    handled((c) => c.json(admin.insights(readQuery(c, InsightsQuery)))),
  );
}
