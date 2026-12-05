// TriggerManager (07-triggers.md §1): the single-instance lock and passive mode,
// activation (all or nothing), reactivation on save, the trigger context, webhook routes and the
// one scheduler timer. Executions it starts go through the ExecutionManager like manual ones.

import { WorkflowError } from "../errors.ts";
import type { EmitOptions } from "../trigger-node-types.ts";
import type { RegisteredNodeType } from "../registry.ts";
import type { Issue, Item, WorkflowFile, WorkflowNode } from "../types.ts";
import { Scheduler } from "./scheduler.ts";
import { createTriggerContext, startTriggeredExecution, type TriggerContextHost } from "./trigger-context.ts";
import { matchWebhook, publicRouteUrl, TestWebhooks, webhookRoutes, type WebhookMatch } from "./webhook-routes.ts";
import { RateLimiter } from "./webhook-router.ts";
import { TriggerLock } from "./lock.ts";
import { FolderWatcher } from "./folder-watcher.ts";
import { TriggerStateRepository } from "./state.ts";
import type {
  ActivationState,
  ActiveTrigger,
  ActiveWorkflow,
  TriggerManagerDependencies,
  TriggerManagerStatus,
} from "./trigger-types.ts";
import { activationIssues, triggerNodesOf } from "./activation-checks.ts";

const LOCK_RETRY_MS = 30_000;

export class TriggerManager {
  status: TriggerManagerStatus = "starting";
  private readonly lock: TriggerLock;
  private lockRetry: ReturnType<typeof setInterval> | undefined;
  private readonly active = new Map<string, ActiveWorkflow>();
  private readonly failures = new Map<string, { error: string; issues?: Issue[] }>();
  readonly testWebhooks: TestWebhooks;
  private readonly contextHost: TriggerContextHost;
  private readonly scheduler: Scheduler;
  private readonly state: TriggerStateRepository;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly folders: FolderWatcher;
  /** Aborted on deactivation: the `signal` of every trigger context of a workflow. */
  private readonly aborts = new Map<string, AbortController[]>();
  private readonly now: () => number;
  readonly rateLimiter: RateLimiter;

  private readonly deps: TriggerManagerDependencies;

  constructor(deps: TriggerManagerDependencies) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.scheduler = new Scheduler(this.now);
    this.rateLimiter = new RateLimiter(this.now);
    this.state = new TriggerStateRepository(deps.db);
    this.lock = new TriggerLock(deps.lockPath, () => void this.becomePassive());
    this.folders = new FolderWatcher(() => void this.onFilesChanged());
    this.testWebhooks = new TestWebhooks(this.now, (workflow, nodeName) => webhookRoutes(workflow, this.triggerNodes(workflow), "test", nodeName));
    this.contextHost = {
      deps,
      state: this.state,
      scheduler: this.scheduler,
      abortController: (workflowId) => {
        const controller = new AbortController();
        this.aborts.set(workflowId, [...(this.aborts.get(workflowId) ?? []), controller]);
        return controller;
      },
      emit: (workflow, node, items, options) => this.emit(workflow, node, items, options),
    };
  }

  /** The process that runs the triggers, as far as known. */
  get lockOwnerPid(): number | undefined {
    return this.lock.ownerPid;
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

  async start(): Promise<void> {
    if (process.env.P2W_WORKFLOWS === "0") {
      this.status = "stopped";
      return;
    }
    if (await this.lock.take()) {
      await this.becomeReady();
      return;
    }
    this.status = "passive";
    console.warn(`[pi2web:workflow] triggers run in process ${this.lockOwnerPid ?? "?"}; this one is passive`);
    this.lockRetry = setInterval(() => {
      void this.lock.take().then((ok) => {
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
    this.folders.watch(this.deps.watchDirs?.() ?? [this.deps.workflowsDir]);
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
    this.folders.close();
    for (const id of [...this.active.keys()]) await this.stopTriggers(id);
    this.scheduler.stop();
    this.testWebhooks.clear();
    await this.lock.free();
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
    return triggerNodesOf(this.deps.registry(), workflow);
  }

  /** Issues that block activation: validation errors, manual-only triggers, path conflicts. */
  activationIssues(workflow: WorkflowFile): Issue[] {
    return activationIssues(workflow, this.deps, this.active);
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
      this.testWebhooks.unregister(id);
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
    this.testWebhooks.unregister(id);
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
    const entry: ActiveWorkflow = { workflow: snapshot, triggers: [], routes: webhookRoutes(snapshot, this.triggerNodes(snapshot), "production") };
    try {
      for (const { node, registered } of this.triggerNodes(snapshot)) {
        const activateTrigger = registered.definition.trigger?.activate;
        if (!activateTrigger) continue;
        const handle = await activateTrigger(createTriggerContext(this.contextHost, snapshot, node, registered));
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

  private async emit(workflow: WorkflowFile, node: WorkflowNode, items: Item[], options: EmitOptions): Promise<string | undefined> {
    const active = this.active.get(workflow.id);
    if (this.status !== "ready" || !active) return undefined;
    return startTriggeredExecution({ start: this.deps.start, state: this.state, now: this.now }, active.workflow, node, items, options);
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

  /** The route a request hits: an active workflow's, or a test route while the editor listens. */
  findWebhook(kind: "production" | "test", method: string, rawPath: string): WebhookMatch | { status: 404 | 405 } {
    const routes = kind === "production" ? [...this.active.values()].flatMap((entry) => entry.routes) : this.testWebhooks.live();
    return matchWebhook(routes, method, rawPath);
  }

  registeredWebhooks(): { method: string; path: string; workflowId: string; node: string; kind: "production" | "test" }[] {
    const production = [...this.active.values()].flatMap((entry) => entry.routes);
    return [...production, ...this.testWebhooks.all()].map((route) => ({ method: route.method, path: route.path, workflowId: route.workflow.id, node: route.node.name, kind: route.kind }));
  }
}
