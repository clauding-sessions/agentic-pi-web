// Global workflow settings and $vars, health, backup, prune, audit log,
// plugins and insights (08 §5–6).
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { readJson, readQuery, type App } from "@pi2web/server";
import { backupWorkflows } from "@pi2web/workflows";
import { computeInsights } from "@pi2web/workflows/insights";
import { workflowsDbPath } from "@pi2web/workflows/paths";
import { unprotectedHost } from "@pi2web/workflows/triggers/manager";
import { z } from "zod";
import { ApiError, handled, type RouteDeps } from "./http.ts";
import { AuditQuery, BackupBody, InsightsQuery, VariablesBody } from "./schemas.ts";

/** Any settings object: the repository keeps the known keys and normalizes their values. */
const SettingsBody = z.record(z.string(), z.unknown());

const DAY_MS = 86_400_000;

export function adminRoutes(app: App, deps: RouteDeps): void {
  app.get(
    "/api/workflows/settings",
    handled((c) => c.json(deps.service().settings.get())),
  );

  app.put(
    "/api/workflows/settings",
    handled(async (c) => {
      const body = await readJson(c, SettingsBody);
      const service = deps.service();
      const settings = service.settings.update(body);
      // Names, not values (12 §7).
      service.executions.audit("settings_changed", { data: { keys: Object.keys(body).sort() } });
      return c.json(settings);
    }),
  );

  app.get(
    "/api/workflows/variables",
    handled((c) => c.json({ items: deps.service().settings.variables() })),
  );

  app.put(
    "/api/workflows/variables",
    handled(async (c) => {
      const body = await readJson(c, VariablesBody);
      const items = body.items.map((item) => ({
        key: typeof item.key === "string" || typeof item.key === "number" ? String(item.key) : "",
        value: typeof item.value === "string" || typeof item.value === "number" || typeof item.value === "boolean" ? String(item.value) : "",
      }));
      const service = deps.service();
      let saved: ReturnType<typeof service.settings.replaceVariables>;
      try {
        saved = service.settings.replaceVariables(items);
      } catch (error) {
        // "Invalid variable key: …", "Duplicate variable key: …"
        throw new ApiError("invalid_request", error instanceof Error ? error.message.slice(0, 300) : "Invalid variables");
      }
      service.executions.audit("variables_changed", { data: { keys: saved.map((item) => item.key) } });
      return c.json({ items: saved });
    }),
  );

  // Reachable without login (Docker health checks): an anonymous caller gets only { status }.
  app.get("/api/workflows/health", (c) => {
    const status = deps.status();
    const httpStatus = status === "ready" || status === "passive" ? 200 : 503;
    if (!c.get("authenticated") || (status !== "ready" && status !== "passive" && status !== "starting")) return c.json({ status }, httpStatus);
    const service = deps.service();
    const counts = service.executions.countByStatus();
    const dbSizeBytes = statSync(workflowsDbPath(service.agentDir), { throwIfNoEntry: false })?.size ?? 0;
    const next = service.triggers.nextDue(1)[0];
    const exposed = unprotectedHost();
    return c.json(
      {
        status,
        running: service.manager.runningCount,
        queued: service.manager.queuedCount,
        waiting: counts.waiting,
        dbSizeBytes,
        pid: process.pid,
        ...(service.triggers.lockOwnerPid !== undefined ? { lockOwnerPid: service.triggers.lockOwnerPid } : {}),
        ...(next ? { nextTriggerAt: next.nextDueAt } : {}),
        credentialKey: service.credentials.keyStatus(),
        ...(exposed ? { unprotectedHost: exposed } : {}),
      },
      httpStatus,
    );
  });

  // Workflows, database and files into a new folder on the server (12 §8.5), as `pi2web workflows backup`.
  app.post(
    "/api/workflows/backup",
    handled(async (c) => {
      const body = await readJson(c, BackupBody);
      if (!isAbsolute(body.target) || body.target.includes("\0")) throw new ApiError("invalid_request", "target must be an absolute folder path");
      const destination = resolve(body.target);
      // An existing target is checked itself too: an empty folder or a link to one outside the
      // file scope must not receive the backup through an allowed parent.
      const exists = existsSync(destination);
      if (!(await deps.scope.allows(dirname(destination))) || (exists && !(await deps.scope.allows(destination)))) {
        throw new ApiError("cwd_not_allowed", "Pi2Web may not write there; choose a folder inside a project", 403);
      }
      if (exists && (!statSync(destination).isDirectory() || readdirSync(destination).length)) throw new ApiError("backup_failed", "The target folder is not empty", 409);
      const service = deps.service();
      const manifest = backupWorkflows(service.db, service.agentDir, destination, { binary: body.binary !== false });
      service.executions.audit("backup", { data: { target: destination } });
      return c.json({ manifest });
    }),
  );

  app.post(
    "/api/workflows/prune",
    handled(async (c) => c.json(await deps.service().prune())),
  );

  app.get(
    "/api/workflows/audit",
    handled((c) => {
      const query = readQuery(c, AuditQuery);
      const items = deps.service().executions.auditEntries({
        ...(query.action ? { action: query.action } : {}),
        ...(query.workflowId ? { workflowId: query.workflowId } : {}),
        ...(query.before ? { before: query.before } : {}),
        ...(query.limit ? { limit: query.limit } : {}),
      });
      return c.json({ items });
    }),
  );

  app.get(
    "/api/workflows/plugins",
    handled((c) => {
      const service = deps.service();
      return c.json({ plugins: service.plugins, registryErrors: service.registry.errors });
    }),
  );

  app.post(
    "/api/workflows/plugins",
    handled(async (c) => {
      const service = deps.service();
      const plugins = await service.syncPlugins();
      return c.json({ plugins, registryErrors: service.registry.errors });
    }),
  );

  // Default range: the last 7 days.
  app.get(
    "/api/workflows/insights",
    handled((c) => {
      const query = readQuery(c, InsightsQuery);
      const to = query.to ?? new Date().toISOString();
      const from = query.from ?? new Date(Date.parse(to) - 7 * DAY_MS).toISOString();
      const fromMs = Date.parse(from);
      const toMs = Date.parse(to);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) throw new ApiError("invalid_request", "from and to must be ISO times with from before to");
      return c.json(computeInsights(deps.service().db, { from, to, ...(query.workflowId ? { workflowId: query.workflowId } : {}), includeTests: query.tests === "1" }));
    }),
  );
}
