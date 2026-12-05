// TriggerManager (07-triggers.md §1): the single-instance lock and passive mode,
// activation (all or nothing), reactivation on save, the trigger context, webhook routes and the
// one scheduler timer. Executions it starts go through the ExecutionManager like manual ones.

import { credentialAccess } from "../http/credential-access.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";
import { WorkflowError } from "../errors.ts";
import type { StartExecutionInput } from "../engine/execution-types.ts";
import type { RunResult } from "../engine/run-types.ts";
import type { EmitOptions, NodeLogger, TriggerContext, TriggerHandle, WebhookImplementation } from "../node-types.ts";
import { getByPath, matchesDisplayOptions, withDefaults } from "../parameters.ts";
import { isTriggerType, type NodeTypeRegistry, type RegisteredNodeType } from "../registry.ts";
import type { ExecutionSummary, Issue, Item, WorkflowFile, WorkflowNode } from "../types.ts";
import { Scheduler } from "./scheduler.ts";
import { RateLimiter } from "./webhook-router.ts";
import { takeLock } from "./lock.ts";
import { TriggerStateRepository } from "./state.ts";

export type TriggerManagerStatus = "starting" | "ready" | "passive" | "draining" | "stopped";

const LOCK_RETRY_MS = 30_000;
const TEST_WEBHOOK_TTL_MS = 120_000;
const WATCH_DEBOUNCE_MS = 500;

export interface ActivationState {
  active: boolean;
  error?: string;
  issues?: Issue[];
  webhookUrls?: string[];
  nextRunAt?: string;
}

export interface WebhookRoute {
  method: string;
  path: string;
  segments: string[];
  isDynamic: boolean;
  workflow: WorkflowFile;
  node: WorkflowNode;
  kind: "production" | "test";
  expiresAt?: number;
}

export interface TriggerManagerDependencies {
  db: DatabaseSync;
  lockPath: string;
  workflowsDir: string;
  /** Every folder with workflow files (global and project folders); default: workflowsDir. */
  watchDirs?: () => string[];
  registry: () => NodeTypeRegistry;
  load: (id: string) => WorkflowFile | undefined;
  listActive: () => string[];
  setActive: (id: string, active: boolean) => WorkflowFile;
  /** Index sync after a file changed outside Pi2Web. */
  syncIndex: () => { changed: string[]; removed: string[] };
  validateForActivation: (workflow: WorkflowFile) => Issue[];
  start: (input: StartExecutionInput) => { executionId: string; done: Promise<ExecutionSummary>; result: Promise<RunResult | undefined> };
  isWorkflowBusy: (workflowId: string) => boolean;
  assertPathAllowed: (path: string) => Promise<void>;
  audit: (action: string, details: { workflowId?: string; executionId?: string; data?: unknown }) => void;
  timezone: () => string;
  /** Whether an agent node may write or run commands (profile, sub-nodes); default: its tool preset. */
  agentMayWrite?: (workflow: WorkflowFile, node: WorkflowNode) => boolean;
  /** Called once this process holds the lock (at start or after a takeover): recovery, pruning. */
  onReady?: () => void;
  /** Credentials for plugin triggers (`getCredentials`, `helpers.httpRequest`; P7). */
  resolveCredential?: (id: string) => { id: string; name: string; type: string; data: Record<string, unknown> };
  saveCredentialData?: (id: string, data: Record<string, unknown>) => void;
  /** Fire-and-forget hooks for the UI (activation changed). */
  onActivationChanged?: (workflowId: string) => void;
  now?: () => number;
}

interface ActiveTrigger {
  node: WorkflowNode;
  handle: TriggerHandle;
}

interface ActiveWorkflow {
  workflow: WorkflowFile;
  triggers: ActiveTrigger[];
  routes: WebhookRoute[];
}

/** The public address of a route: hosted form and chat pages have their own prefixes (P6). */
export function publicRouteUrl(base: string, path: string, nodeType: string, kind: "production" | "test" = "production"): string {
  const test = kind === "test" ? "-test" : "";
  if (nodeType === "pi.formTrigger" && path.startsWith("form/")) return `${base}/form${test}/${path.slice(5)}`;
  if (nodeType === "pi.chatTrigger" && path.startsWith("chat/")) return `${base}/chat${test}/${path.slice(5)}`;
  return `${base}/webhook${test}/${path}`;
}

export function normalizeWebhookPath(path: string): string {
  return path.split("/").map((segment) => segment.trim()).filter(Boolean).join("/");
}

function logger(prefix: string): NodeLogger {
  return {
    debug: () => {},
    info: (message) => console.warn(`[pi2web:workflow] ${prefix} ${message}`),
    warn: (message) => console.warn(`[pi2web:workflow] ${prefix} ${message}`),
    error: (message) => console.error(`[pi2web:workflow] ${prefix} ${message}`),
  };
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function lockOwner(lockPath: string): number | undefined {
  try {
    const parsed = JSON.parse(readFileSync(`${lockPath}.owner`, "utf8")) as { pid?: unknown };
    return typeof parsed.pid === "number" ? parsed.pid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The non-loopback host Pi2Web listens on without a login (12 §2.5), else undefined. Pi2Web logs in
 * with a token or a password unless P2W_AUTH=none, which the server allows on loopback only; this
 * stays as a second line.
 */
export function unprotectedHost(environment: NodeJS.ProcessEnv = process.env): string | undefined {
  if (environment.P2W_AUTH?.trim() !== "none") return undefined;
  const host = (environment.P2W_HOST ?? "").trim().toLowerCase();
  const loopback = !host || host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
  return loopback ? undefined : host;
}

/** Activating a workflow whose agents may write or run shell commands needs a password on an exposed host (12 §2.5). */
export function unsafeExposureIssues(workflow: WorkflowFile, environment: NodeJS.ProcessEnv = process.env, mayWrite?: (workflow: WorkflowFile, node: WorkflowNode) => boolean): Issue[] {
  const host = unprotectedHost(environment);
  if (!host || environment.P2W_ALLOW_UNPROTECTED_ACTIVATION === "1") return [];
  const writing = new Set(["bash", "edit", "write", "powershell"]);
  return workflow.nodes.filter((node) => {
    if (node.disabled || (node.type !== "pi.agent" && node.type !== "pi.remoteAgent")) return false;
    if (node.type === "pi.remoteAgent" || mayWrite) return node.type === "pi.remoteAgent" || mayWrite?.(workflow, node) === true; // a Remote agent has its PC's tools (T12.5)
    const tools = node.parameters.tools ?? "configured";
    if (tools === "read-only" || tools === "none") return false;
    if (tools === "custom") {
      const list = String(node.parameters.toolList ?? "").split(/[\s,]+/).map((name) => name.trim().toLowerCase());
      return list.some((name) => writing.has(name));
    }
    return true;
  }).map((node) => ({
    nodeName: node.name,
    severity: "error" as const,
    code: "invalid_parameter" as const,
    message: `"${node.name}" may write files or run commands, and Pi2Web runs without a password on ${host} (unsafe_exposed_instance)`,
  }));
}

export class TriggerManager {
  status: TriggerManagerStatus = "starting";
  private brokeDeadLock = false;
  lockOwnerPid: number | undefined;
  private release: (() => Promise<void>) | undefined;
  private lockRetry: ReturnType<typeof setInterval> | undefined;
  private readonly active = new Map<string, ActiveWorkflow>();
  private readonly failures = new Map<string, { error: string; issues?: Issue[] }>();
  private readonly tests = new Map<string, WebhookRoute[]>();
  private readonly scheduler: Scheduler;
  private readonly state: TriggerStateRepository;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly watchers = new Map<string, FSWatcher>();
  /** Aborted on deactivation: the `signal` of every trigger context of a workflow. */
  private readonly aborts = new Map<string, AbortController[]>();
  private watchTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly now: () => number;
  readonly rateLimiter: RateLimiter;

  private readonly deps: TriggerManagerDependencies;

  constructor(deps: TriggerManagerDependencies) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.scheduler = new Scheduler(this.now);
    this.rateLimiter = new RateLimiter(this.now);
    this.state = new TriggerStateRepository(deps.db);
  }

  get triggerState(): TriggerStateRepository {
    return this.state;
  }

  /** Serialises activation changes so a save during boot activation cannot interleave. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.then(task, task);
    this.chain = next.catch(() => undefined);
    return next;
  }

  // ------------------------------------------------------------------ lock

  private async tryLock(): Promise<boolean> {
    mkdirSync(dirname(this.deps.lockPath), { recursive: true });
    try {
      this.release = await takeLock(this.deps.lockPath, {
        stale: 30_000,
        update: 10_000,
        onCompromised: (error) => {
          console.error("[pi2web:workflow] the workflow lock was compromised:", error.message);
          this.release = undefined;
          void this.becomePassive();
        },
      });
      writeFileSync(`${this.deps.lockPath}.owner`, `${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`, { mode: 0o600 });
      this.lockOwnerPid = process.pid;
      return true;
    } catch (error) {
      if ((error as { code?: string }).code !== "ELOCKED") {
        console.error("[pi2web:workflow] could not take the workflow lock:", error instanceof Error ? error.message : error);
      }
      this.lockOwnerPid = lockOwner(this.deps.lockPath);
      // The owner was killed (kill -9, a crash): its lock is not stale yet, but nobody holds it.
      // Same host only, which the agent dir is (one container, one machine).
      if (this.lockOwnerPid !== undefined && this.lockOwnerPid !== process.pid && !processAlive(this.lockOwnerPid) && !this.brokeDeadLock) {
        console.warn(`[pi2web:workflow] the trigger lock of process ${this.lockOwnerPid} is left over: taking it`);
        this.brokeDeadLock = true;
        rmSync(this.deps.lockPath, { recursive: true, force: true });
        rmSync(`${this.deps.lockPath}.owner`, { force: true });
        try {
          return await this.tryLock();
        } finally {
          this.brokeDeadLock = false;
        }
      }
      return false;
    }
  }

  async start(): Promise<void> {
    if (process.env.P2W_WORKFLOWS === "0") {
      this.status = "stopped";
      return;
    }
    if (await this.tryLock()) {
      await this.becomeReady();
      return;
    }
    this.status = "passive";
    console.warn(`[pi2web:workflow] triggers run in process ${this.lockOwnerPid ?? "?"}; this one is passive`);
    this.lockRetry = setInterval(() => {
      void this.tryLock().then((ok) => {
        if (!ok) return;
        if (this.lockRetry) clearInterval(this.lockRetry);
        this.lockRetry = undefined;
        return this.becomeReady();
      });
    }, LOCK_RETRY_MS);
    this.lockRetry.unref?.();
  }

  private async becomeReady(): Promise<void> {
    this.deps.db.exec(`DELETE FROM webhooks`);
    this.status = "ready";
    await this.activateAll();
    this.watchFiles();
    try {
      this.deps.onReady?.();
    } catch (error) {
      console.error("[pi2web:workflow] the ready hook failed:", error instanceof Error ? error.message : error);
    }
  }

  private async becomePassive(): Promise<void> {
    for (const id of [...this.active.keys()]) await this.stopTriggers(id);
    this.status = "passive";
  }

  private async activateAll(): Promise<void> {
    for (const id of this.deps.listActive()) {
      await this.serial(async () => {
        const workflow = this.deps.load(id);
        if (!workflow?.active) return;
        try {
          await this.startTriggers(workflow);
          this.failures.delete(id);
        } catch (error) {
          this.recordFailure(id, error);
          console.error(`[pi2web:workflow] wf=${id} could not be activated at start:`, error instanceof Error ? error.message : error);
        }
      });
    }
  }

  /** Watches every workflow folder; call again when a project folder was added. */
  watchFiles(): void {
    if (this.status === "stopped") return;
    const dirs = new Set(this.deps.watchDirs?.() ?? [this.deps.workflowsDir]);
    for (const [dir, watcher] of this.watchers) {
      if (dirs.has(dir)) continue;
      watcher.close();
      this.watchers.delete(dir);
    }
    for (const dir of dirs) {
      if (this.watchers.has(dir) || !existsSync(dir)) continue;
      try {
        const watcher = watch(dir, { persistent: false }, () => {
          if (this.watchTimer) clearTimeout(this.watchTimer);
          this.watchTimer = setTimeout(() => void this.onFilesChanged(), WATCH_DEBOUNCE_MS);
          this.watchTimer.unref?.();
        });
        watcher.on("error", () => {
          watcher.close();
          this.watchers.delete(dir);
        });
        this.watchers.set(dir, watcher);
      } catch {
        // A folder that cannot be watched is still read at every list request.
      }
    }
  }

  /** 01 §1: a file changed outside Pi2Web; an active workflow runs its new version. */
  private async onFilesChanged(): Promise<void> {
    let result: { changed: string[]; removed: string[] };
    try {
      result = this.deps.syncIndex();
    } catch {
      return;
    }
    for (const id of result.removed) await this.serial(() => this.stopTriggers(id));
    for (const id of result.changed) {
      await this.serial(async () => {
        const workflow = this.deps.load(id);
        const running = this.active.get(id);
        if (!workflow) return;
        if (running && running.workflow.versionId === workflow.versionId && workflow.active) return;
        if (!workflow.active) {
          if (running) await this.stopTriggers(id);
          return;
        }
        try {
          await this.replace(workflow);
        } catch (error) {
          this.recordFailure(id, error);
        }
      });
    }
  }

  async close(): Promise<void> {
    this.status = "stopped";
    if (this.lockRetry) clearInterval(this.lockRetry);
    if (this.watchTimer) clearTimeout(this.watchTimer);
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    for (const id of [...this.active.keys()]) await this.stopTriggers(id);
    this.scheduler.stop();
    this.tests.clear();
    if (this.release) {
      try {
        await this.release();
      } catch {
        // already released
      }
      this.release = undefined;
      rmSync(`${this.deps.lockPath}.owner`, { force: true });
    }
  }

  /** Graceful shutdown: no new trigger starts; webhooks answer 503 (12 §8.4). */
  drain(): void {
    if (this.status === "ready") this.status = "draining";
    this.scheduler.stop();
  }

  // ------------------------------------------------------------------ activation

  private recordFailure(id: string, error: unknown): void {
    const issues = (error as { details?: { issues?: Issue[] } }).details?.issues;
    this.failures.set(id, { error: error instanceof Error ? error.message : String(error), ...(issues ? { issues } : {}) });
  }

  private requireReady(): void {
    if (this.status === "passive") {
      throw new WorkflowError("manager_passive", `Triggers are run by process ${this.lockOwnerPid ?? "?"}`);
    }
    if (this.status !== "ready") throw new WorkflowError("manager_unavailable", "The trigger manager is not ready");
  }

  private triggerNodes(workflow: WorkflowFile): { node: WorkflowNode; registered: RegisteredNodeType }[] {
    const registry = this.deps.registry();
    return workflow.nodes
      .map((node) => ({ node, registered: registry.get(node.type) }))
      .filter((entry): entry is { node: WorkflowNode; registered: RegisteredNodeType } => !entry.node.disabled && isTriggerType(entry.registered));
  }

  /** Issues that block activation: validation errors, manual-only triggers, path conflicts. */
  activationIssues(workflow: WorkflowFile): Issue[] {
    const issues = this.deps.validateForActivation(workflow).filter((issue) => issue.severity === "error");
    const triggers = this.triggerNodes(workflow);
    if (triggers.length > 0 && triggers.every(({ registered }) => registered.definition.trigger?.manualOnly)) {
      issues.push({ severity: "error", code: "no_trigger", message: "A workflow with only a Manual Trigger cannot be activated" });
    }
    for (const route of this.routesOf(workflow, "production")) {
      for (const [otherId, other] of this.active) {
        if (otherId === workflow.id) continue;
        const clash = other.routes.find((candidate) => candidate.method === route.method && candidate.path === route.path);
        if (clash) {
          issues.push({
            nodeName: route.node.name,
            severity: "error",
            code: "webhook_path_conflict",
            message: `${route.method} /webhook/${route.path} is used by "${other.workflow.name}"`,
          });
        }
      }
    }
    issues.push(...unsafeExposureIssues(workflow, process.env, this.deps.agentMayWrite));
    return issues;
  }

  async activate(id: string): Promise<ActivationState> {
    this.requireReady();
    return this.serial(async () => {
      const workflow = this.deps.load(id);
      if (!workflow) throw new WorkflowError("not_found", "Workflow not found");
      const running = this.active.get(id);
      if (running && workflow.active && running.workflow.versionId === workflow.versionId) return this.activation(id);
      if (running) await this.replace({ ...workflow, active: true });
      else await this.startTriggers({ ...workflow, active: true });
      this.failures.delete(id);
      this.deps.setActive(id, true);
      this.deps.audit("workflow_activated", { workflowId: id, data: { versionId: workflow.versionId } });
      this.deps.onActivationChanged?.(id);
      return this.activation(id);
    });
  }

  async deactivate(id: string): Promise<ActivationState> {
    return this.serial(async () => {
      await this.stopTriggers(id);
      this.failures.delete(id);
      // A later activation starts fresh: no missed runs, a new Git cursor (07 §3, §9).
      this.state.removeWorkflow(id);
      const workflow = this.deps.load(id);
      if (workflow?.active) this.deps.setActive(id, false);
      this.unregisterTestWebhooks(id);
      this.deps.audit("workflow_deactivated", { workflowId: id });
      this.deps.onActivationChanged?.(id);
      return this.activation(id);
    });
  }

  /** Saving an active workflow re-activates it; on failure the old version stays active (07 §1.2). */
  async onSaved(workflow: WorkflowFile): Promise<ActivationState> {
    if (!workflow.active || this.status !== "ready") return this.activation(workflow.id);
    return this.serial(async () => {
      try {
        await this.replace(workflow);
        this.failures.delete(workflow.id);
      } catch (error) {
        this.recordFailure(workflow.id, error);
      }
      return this.activation(workflow.id);
    });
  }

  async onDeleted(id: string): Promise<void> {
    await this.serial(() => this.stopTriggers(id));
    this.unregisterTestWebhooks(id);
    this.failures.delete(id);
    this.state.removeWorkflow(id);
  }

  /** Swaps the running version for `workflow`; the old one comes back if the new one fails. */
  private async replace(workflow: WorkflowFile): Promise<void> {
    const previous = this.active.get(workflow.id)?.workflow;
    await this.stopTriggers(workflow.id);
    try {
      await this.startTriggers(workflow);
    } catch (error) {
      if (previous) {
        try {
          await this.startTriggers(previous);
        } catch (restoreError) {
          console.error(`[pi2web:workflow] wf=${workflow.id} the previous version could not be restored:`, restoreError instanceof Error ? restoreError.message : restoreError);
        }
      }
      throw error;
    }
  }

  private async startTriggers(workflow: WorkflowFile): Promise<void> {
    const issues = this.activationIssues(workflow);
    const [problem] = issues;
    if (problem) {
      throw Object.assign(new WorkflowError("activation_failed", problem.message), { details: { issues } });
    }
    const snapshot = structuredClone(workflow);
    const entry: ActiveWorkflow = { workflow: snapshot, triggers: [], routes: this.routesOf(snapshot, "production") };
    try {
      for (const { node, registered } of this.triggerNodes(snapshot)) {
        const activateTrigger = registered.definition.trigger?.activate;
        if (!activateTrigger) continue;
        const handle = await activateTrigger(this.context(snapshot, node, registered));
        entry.triggers.push({ node, handle });
      }
    } catch (error) {
      for (const trigger of entry.triggers) await this.safeDeactivate(snapshot.id, trigger);
      this.scheduler.removeOwner(snapshot.id);
      const message = error instanceof Error ? error.message : String(error);
      throw Object.assign(new WorkflowError("activation_failed", message), {
        details: { issues: [{ severity: "error", code: "invalid_parameter", message } satisfies Issue] },
      });
    }
    this.active.set(snapshot.id, entry);
    const insert = this.deps.db.prepare(`INSERT OR REPLACE INTO webhooks (method, path, workflow_id, node_id, is_dynamic, path_segments) VALUES (?, ?, ?, ?, ?, ?)`);
    for (const route of entry.routes) insert.run(route.method, route.path, snapshot.id, route.node.id, route.isDynamic ? 1 : 0, route.segments.length);
  }

  private async safeDeactivate(workflowId: string, trigger: ActiveTrigger): Promise<void> {
    try {
      await trigger.handle.deactivate();
    } catch (error) {
      console.error(`[pi2web:workflow] wf=${workflowId} node=${trigger.node.name} could not be deactivated:`, error instanceof Error ? error.message : error);
    }
  }

  private async stopTriggers(id: string): Promise<void> {
    const entry = this.active.get(id);
    this.scheduler.removeOwner(id);
    for (const controller of this.aborts.get(id) ?? []) controller.abort();
    this.aborts.delete(id);
    if (!entry) return;
    this.active.delete(id);
    for (const trigger of entry.triggers) await this.safeDeactivate(id, trigger);
    this.deps.db.prepare(`DELETE FROM webhooks WHERE workflow_id = ?`).run(id);
  }

  isActive(id: string): boolean {
    return this.active.has(id);
  }

  activeWorkflow(id: string): WorkflowFile | undefined {
    return this.active.get(id)?.workflow;
  }

  activation(id: string, webhookBase?: string): ActivationState {
    const entry = this.active.get(id);
    const failure = this.failures.get(id);
    const workflow = entry?.workflow ?? this.deps.load(id);
    const nextRuns = entry?.triggers.map((trigger) => trigger.handle.nextRunAt?.()).filter((value): value is string => Boolean(value)).sort() ?? [];
    const routes = entry?.routes ?? [];
    return {
      active: Boolean(workflow?.active),
      ...(failure ? { error: failure.error, ...(failure.issues ? { issues: failure.issues } : {}) } : {}),
      ...(webhookBase && routes.length ? { webhookUrls: [...new Set(routes.map((route) => publicRouteUrl(webhookBase, route.path, route.node.type)))] } : {}),
      ...(nextRuns[0] ? { nextRunAt: nextRuns[0] } : {}),
    };
  }

  // ------------------------------------------------------------------ trigger context

  private context(workflow: WorkflowFile, node: WorkflowNode, registered: RegisteredNodeType): TriggerContext {
    const params = withDefaults(registered.definition.properties, node.parameters);
    const owner = `${workflow.id}:${node.id}`;
    const timezone = workflow.settings.timezone ?? this.deps.timezone();
    const controller = new AbortController();
    this.aborts.set(workflow.id, [...(this.aborts.get(workflow.id) ?? []), controller]);
    const access = credentialAccess({
      ...(this.deps.resolveCredential ? { resolveCredential: this.deps.resolveCredential } : {}),
      registry: this.deps.registry,
      save: (id, data) => this.deps.saveCredentialData?.(id, data),
      used: (credential) => this.deps.audit("credential_used", { workflowId: workflow.id, data: { node: node.name, credentialId: credential.id } }),
    });
    const declared = (name: string) => {
      if (!registered.definition.credentials?.some((credential) => credential.name === name)) {
        throw new WorkflowError("invalid_parameter", `Node "${node.name}" did not declare credential "${name}"`);
      }
    };
    return {
      node,
      workflow: { id: workflow.id, name: workflow.name, active: true, timezone },
      settings: workflow.settings,
      getNodeParameter: <T>(name: string, fallback?: T) => {
        const value = name in params ? params[name] : getByPath(params, name);
        return (value === undefined ? fallback : value) as T;
      },
      emit: async (items: Item[], options: EmitOptions = {}) => this.emit(workflow, node, items, options),
      getState: () => this.state.get(workflow.id, node.id),
      setState: (patch) => {
        this.state.set(workflow.id, node.id, patch);
      },
      getStaticData: () => {
        const key = `node:${node.name}`;
        const data = workflow.staticData as Record<string, unknown>;
        if (!data[key] || typeof data[key] !== "object") data[key] = {};
        return data[key] as Record<string, unknown>;
      },
      schedule: (at, callback) => this.scheduler.add(owner, at, callback),
      isWorkflowRunning: () => this.deps.isWorkflowBusy(workflow.id),
      assertPathAllowed: (path) => this.deps.assertPathAllowed(path),
      getCredentials: async <T>(name: string) => {
        declared(name);
        return access.data(node, name).data as T;
      },
      signal: controller.signal,
      helpers: {
        httpRequest: async (options) => {
          if (options.credential) declared(options.credential);
          return access.request(node, options, controller.signal, () => {});
        },
      },
      logger: logger(`wf=${workflow.id} node=${node.name}`),
    };
  }

  private async emit(workflow: WorkflowFile, node: WorkflowNode, items: Item[], options: EmitOptions): Promise<string | undefined> {
    const active = this.active.get(workflow.id);
    if (this.status !== "ready" || !active) return undefined;
    if (options.dedupeKey) {
      const existing = this.state.dedupe(workflow.id, options.dedupeKey, this.now());
      if (existing) return undefined;
    }
    try {
      const { executionId } = this.deps.start({
        workflow: structuredClone(active.workflow),
        mode: "trigger",
        triggerNode: node.name,
        triggerItems: items,
        ...(options.customData ? { customData: options.customData } : {}),
      });
      if (options.dedupeKey) this.state.rememberDedupe(workflow.id, options.dedupeKey, executionId, this.now());
      this.state.set(workflow.id, node.id, { lastFiredAt: new Date(this.now()).toISOString(), lastError: undefined });
      return executionId;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.set(workflow.id, node.id, { lastError: message });
      console.error(`[pi2web:workflow] wf=${workflow.id} node=${node.name} could not start an execution: ${message}`);
      return undefined;
    }
  }

  /** For the Debug panel (12 §8.6). */
  activeCount(): number {
    return this.active.size;
  }

  routeCount(): number {
    return [...this.active.values()].reduce((count, entry) => count + entry.routes.length, 0);
  }

  nextDue(limit = 20): { workflowId: string; nodeId: string; nextDueAt: string }[] {
    return this.state.nextDue(limit);
  }

  // ------------------------------------------------------------------ webhooks

  private routesOf(workflow: WorkflowFile, kind: "production" | "test", onlyNode?: string): WebhookRoute[] {
    const routes: WebhookRoute[] = [];
    for (const { node, registered } of this.triggerNodes(workflow)) {
      if (onlyNode && node.name !== onlyNode) continue;
      const webhook: WebhookImplementation | undefined = registered.definition.webhook;
      if (!webhook) continue;
      const params = withDefaults(registered.definition.properties, node.parameters);
      const path = normalizeWebhookPath(webhook.path(node, params));
      if (!path) continue;
      const segments = path.split("/");
      for (const method of webhook.methods(params)) {
        routes.push({
          method: method.toUpperCase(),
          path,
          segments,
          isDynamic: segments.some((segment) => segment.startsWith(":")),
          workflow,
          node,
          kind,
        });
      }
    }
    return routes;
  }

  /** Test URL while the editor listens (07 §4: at most 120 s, one call). */
  registerTestWebhook(workflow: WorkflowFile, nodeName: string): { path: string; expiresAt: string } {
    const routes = this.routesOf(structuredClone(workflow), "test", nodeName);
    const [first] = routes;
    if (!first) throw new WorkflowError("invalid_request", `"${nodeName}" is no webhook node with a path`);
    const expiresAt = this.now() + TEST_WEBHOOK_TTL_MS;
    for (const route of routes) route.expiresAt = expiresAt;
    this.tests.set(workflow.id, routes);
    return { path: first.path, expiresAt: new Date(expiresAt).toISOString() };
  }

  unregisterTestWebhooks(workflowId: string): void {
    this.tests.delete(workflowId);
  }

  testWebhookOf(workflowId: string): { path: string; expiresAt: string } | undefined {
    const first = this.tests.get(workflowId)?.[0];
    if (first?.expiresAt === undefined || first.expiresAt < this.now()) return undefined;
    return { path: first.path, expiresAt: new Date(first.expiresAt).toISOString() };
  }

  /** Exact route first, then dynamic routes of the same length, most static segments winning. */
  findWebhook(kind: "production" | "test", method: string, rawPath: string): { route: WebhookRoute; params: Record<string, string> } | { status: 404 | 405 } {
    const path = normalizeWebhookPath(rawPath);
    const segments = path ? path.split("/") : [];
    let routes: WebhookRoute[];
    if (kind === "production") {
      routes = [...this.active.values()].flatMap((entry) => entry.routes);
    } else {
      const now = this.now();
      for (const [id, list] of this.tests) if ((list[0]?.expiresAt ?? 0) < now) this.tests.delete(id);
      routes = [...this.tests.values()].flat();
    }
    const matches = (route: WebhookRoute) => {
      if (route.segments.length !== segments.length) return null;
      const params: Record<string, string> = {};
      for (const [index, segment] of segments.entries()) {
        const expected = route.segments[index] ?? "";
        if (expected.startsWith(":")) params[expected.slice(1)] = segment;
        else if (expected !== segment) return null;
      }
      return params;
    };
    const candidates = routes
      .map((route) => ({ route, params: matches(route) }))
      .filter((entry): entry is { route: WebhookRoute; params: Record<string, string> } => entry.params !== null)
      .sort((left, right) => right.route.segments.filter((segment) => !segment.startsWith(":")).length
        - left.route.segments.filter((segment) => !segment.startsWith(":")).length);
    const upper = method.toUpperCase();
    const hit = candidates.find((entry) => entry.route.method === upper || (upper === "HEAD" && entry.route.method === "GET"));
    if (hit) return hit;
    if (candidates.length) return { status: 405 };
    return { status: 404 };
  }

  /** A test call is one-shot: the editor's listener ends with it. */
  consumeTest(route: WebhookRoute): void {
    if (route.kind === "test") this.tests.delete(route.workflow.id);
  }

  /** A test chat stays open while it is used: each message gives it another 120 s (P6). */
  touchTest(route: WebhookRoute): void {
    if (route.kind !== "test") return;
    const expiresAt = this.now() + TEST_WEBHOOK_TTL_MS;
    for (const entry of this.tests.get(route.workflow.id) ?? []) entry.expiresAt = expiresAt;
  }

  registeredWebhooks(): { method: string; path: string; workflowId: string; node: string; kind: "production" | "test" }[] {
    const production = [...this.active.values()].flatMap((entry) => entry.routes);
    const tests = [...this.tests.values()].flat();
    return [...production, ...tests].map((route) => ({ method: route.method, path: route.path, workflowId: route.workflow.id, node: route.node.name, kind: route.kind }));
  }

  /** Whether a credential-requiring parameter of a node is visible (used by validation). */
  static credentialVisible(registered: RegisteredNodeType, node: WorkflowNode, displayOptions: Parameters<typeof matchesDisplayOptions>[0]): boolean {
    return matchesDisplayOptions(displayOptions, withDefaults(registered.definition.properties, node.parameters));
  }
}
