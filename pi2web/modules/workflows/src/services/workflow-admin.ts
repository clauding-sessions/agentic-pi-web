// The workflow service as a whole (08 §5–6, 12 §7–8): global settings and
// $vars, the health details, backups, insights. Changes are audited by their
// names, never their values.
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type { FileScope } from "@pi2web/files";
import { backupWorkflows, type WorkflowService } from "@pi2web/workflows";
import { computeInsights } from "@pi2web/workflows/insights";
import { workflowsDbPath } from "@pi2web/workflows/paths";
import { unprotectedHost } from "@pi2web/workflows/triggers/activation-checks";
import type { z } from "zod";
import type { AuditQuery, InsightsQuery, VariablesBody } from "../models/schemas.ts";
import { ApiError } from "./api-error.ts";

const DAY_MS = 86_400_000;

export class WorkflowAdmin {
  readonly #service: () => WorkflowService;
  readonly #status: () => string;
  readonly #scope: FileScope;

  /** `service` throws while the workflow service is unavailable; `status` is its health status, or why it could not start. */
  constructor(service: () => WorkflowService, status: () => string, scope: FileScope) {
    this.#service = service;
    this.#status = status;
    this.#scope = scope;
  }

  /** ready, passive, starting, migration_failed or error. */
  status(): string {
    return this.#status();
  }

  settings() {
    return this.#service().settings.get();
  }

  /** Any settings object: the repository keeps the known keys and normalizes their values. */
  updateSettings(changes: Record<string, unknown>) {
    const service = this.#service();
    const settings = service.settings.update(changes);
    service.executions.audit("settings_changed", { data: { keys: Object.keys(changes).sort() } });
    return settings;
  }

  variables() {
    return this.#service().settings.variables();
  }

  /** Replaces every $var; a key that is not a name or comes twice is refused. */
  replaceVariables(raw: z.infer<typeof VariablesBody>["items"]) {
    const items = raw.map((item) => ({
      key: typeof item.key === "string" || typeof item.key === "number" ? String(item.key) : "",
      value: typeof item.value === "string" || typeof item.value === "number" || typeof item.value === "boolean" ? String(item.value) : "",
    }));
    const service = this.#service();
    let saved: ReturnType<typeof service.settings.replaceVariables>;
    try {
      saved = service.settings.replaceVariables(items);
    } catch (error) {
      // "Invalid variable key: …", "Duplicate variable key: …"
      throw new ApiError("invalid_request", error instanceof Error ? error.message.slice(0, 300) : "Invalid variables");
    }
    service.executions.audit("variables_changed", { data: { keys: saved.map((item) => item.key) } });
    return saved;
  }

  /** What a signed-in caller of the health check sees besides the status. */
  healthDetails() {
    const service = this.#service();
    const next = service.triggers.nextDue(1)[0];
    const exposed = unprotectedHost();
    return {
      running: service.manager.runningCount,
      queued: service.manager.queuedCount,
      waiting: service.executions.countByStatus().waiting,
      dbSizeBytes: statSync(workflowsDbPath(service.agentDir), { throwIfNoEntry: false })?.size ?? 0,
      pid: process.pid,
      ...(service.triggers.lockOwnerPid !== undefined ? { lockOwnerPid: service.triggers.lockOwnerPid } : {}),
      ...(next ? { nextTriggerAt: next.nextDueAt } : {}),
      credentialKey: service.credentials.keyStatus(),
      ...(exposed ? { unprotectedHost: exposed } : {}),
    };
  }

  /** Workflows, database and files into a new or empty folder the file scope allows (12 §8.5), as `pi2web workflows backup`. */
  async backup(target: string, binary: boolean) {
    if (!isAbsolute(target) || target.includes("\0")) throw new ApiError("invalid_request", "target must be an absolute folder path");
    const destination = resolve(target);
    // An existing target is checked itself too: an empty folder or a link to one outside the
    // file scope must not receive the backup through an allowed parent.
    const exists = existsSync(destination);
    if (!(await this.#scope.allows(dirname(destination))) || (exists && !(await this.#scope.allows(destination)))) {
      throw new ApiError("cwd_not_allowed", "Pi2Web may not write there; choose a folder inside a project");
    }
    if (exists && (!statSync(destination).isDirectory() || readdirSync(destination).length)) throw new ApiError("backup_failed", "The target folder is not empty");
    const service = this.#service();
    const manifest = backupWorkflows(service.db, service.agentDir, destination, { binary });
    service.executions.audit("backup", { data: { target: destination } });
    return manifest;
  }

  /** Deletes what the retention settings no longer keep. */
  prune() {
    return this.#service().prune();
  }

  auditEntries(query: z.infer<typeof AuditQuery>) {
    return this.#service().executions.auditEntries({
      ...(query.action ? { action: query.action } : {}),
      ...(query.workflowId ? { workflowId: query.workflowId } : {}),
      ...(query.before ? { before: query.before } : {}),
      ...(query.limit ? { limit: query.limit } : {}),
    });
  }

  /** The loaded workflow plugins and the registry's errors; `reload` finds them again first. */
  async plugins(reload: boolean) {
    const service = this.#service();
    const plugins = reload ? await service.syncPlugins() : service.plugins;
    return { plugins, registryErrors: service.registry.errors };
  }

  /** Totals per day, workflow, model and error; by default the last 7 days. */
  insights(query: z.infer<typeof InsightsQuery>) {
    const to = query.to ?? new Date().toISOString();
    const from = query.from ?? new Date(Date.parse(to) - 7 * DAY_MS).toISOString();
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) throw new ApiError("invalid_request", "from and to must be ISO times with from before to");
    return computeInsights(this.#service().db, { from, to, ...(query.workflowId ? { workflowId: query.workflowId } : {}), includeTests: query.tests === "1" });
  }
}
