// [agentic-fork] The workflow service: one per process, kept on globalThis so dev HMR does not
// start a second one (pattern of the registry in lib/rpc-manager.ts). Routes and the
// instrumentation hook reach everything through getWorkflowService().

import type { DatabaseSync } from "node:sqlite";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isBuiltInSubagentsEnabled } from "../subagent-settings";
import { listSubagentProfiles } from "../subagents";
import { agentMayWrite, type PrivilegeProfile } from "./agent/privileges";
import { registerAgentPersistence } from "./agent/session";
import { registerBuilderService } from "./builder/host";
import { cancelEvaluation, EvaluationRepository, startEvaluation } from "./evaluations"; // [agentic-fork] P6
import { registerEvaluationDatasets } from "./nodes/evaluation";
import { CredentialRepository } from "./credentials/store";
import { publishExecutionEvent } from "./engine/events";
import { ExecutionManager, type StartExecutionInput } from "./engine/manager";
import type { StackEntry, WaitingEntry } from "./engine/runner";
import { effectiveSettings } from "./schema";
import type { RunResult } from "./engine/runner";
import { ExecutionRepository } from "./db/executions";
import { MigrationError, openWorkflowDb } from "./db/index";
import { allowedEnvironment, SettingsRepository } from "./db/settings";
import { WorkflowError } from "./errors";
import { buildGraph, reachableFrom } from "./graph";
import { createBuiltinRegistry } from "./nodes/index";
import { mapSubWorkflowInput } from "./nodes/workflow-calls";
import { matchesDisplayOptions, withDefaults } from "./parameters";
import { workflowDataDir, workflowsDbPath, workflowsDir, workflowsLockPath, workflowsTrashDir } from "./paths";
import { BinaryStore } from "./engine/binary";
import type { NodeTypeRegistry } from "./registry";
import { loadWorkflowPlugin, type LoadedPlugin } from "./plugins/loader";
import { getProjectTrustStatus } from "../project-trust";
import { WorkflowStore } from "./store";
import { TriggerManager } from "./triggers/manager";
import { configuredBaseUrl } from "./triggers/urls";
import type { ExecutionEvent, ExecutionSummary, Issue, WorkflowFile, WorkflowNode } from "./types";
import { validateWorkflow } from "./validate";

export type WorkflowServiceStatus = "starting" | "ready" | "passive" | "migration_failed" | "error";

export interface WorkflowService {
  readonly agentDir: string;
  readonly db: DatabaseSync;
  readonly registry: NodeTypeRegistry;
  readonly store: WorkflowStore;
  readonly executions: ExecutionRepository;
  readonly settings: SettingsRepository;
  readonly manager: ExecutionManager;
  readonly credentials: CredentialRepository;
  readonly triggers: TriggerManager;
  /** Test datasets and runs of evaluations (P6). */
  readonly evaluations: EvaluationRepository;
  /** Runs the saved workflow once per dataset row in the background; returns the run id. */
  evaluate(workflowId: string): string;
  cancelEvaluation(runId: string): boolean;
  status: WorkflowServiceStatus;
  /** Resolves once the trigger manager took the lock (or went passive). */
  readonly started: Promise<void>;
  validate(workflow: WorkflowFile, options?: { forActivation?: boolean }): Issue[];
  /** Pi Web's file allow-list for a folder a workflow uses (agents, project workflows). */
  assertCwdAllowed(cwd: string): Promise<void>;
  run(input: StartExecutionInput): ReturnType<ExecutionManager["start"]>;
  /** Boot recovery (02 §8): queued executions start again, crashed ones resume where allowed. */
  recover(crashedIds?: readonly string[]): { requeued: number; resumed: number };
  /** Rebuilds the registry from the built-ins and these plugin packages (11 §4); active workflows that use plugin types are activated again with the new modules. */
  reloadPlugins(dirs: readonly string[]): Promise<LoadedPlugin[]>;
  /** Finds the plugin packages (bundled, Settings › Plugins; plugins/discover.ts) and reloads them (P7). */
  syncPlugins(): Promise<LoadedPlugin[]>;
  readonly plugins: readonly LoadedPlugin[];
  /** Pruning (01 §5): executions, their files, versions, audit; returns what went. */
  prune(now?: number): Promise<{ executions: number; versions: number; audit: number; sessions: number }>;
  close(): Promise<void>;
}

const SERVICE_KEY = "__piWebWorkflowService";

type ServiceScope = typeof globalThis & { [SERVICE_KEY]?: { agentDir: string; service: WorkflowService } };

/** Pi Web's file allow-list (lib/file-access.ts) decides where an agent may work. */
async function assertCwdAllowed(cwd: string): Promise<void> {
  const { getAllowedFileRoots, isExistingFilePathAllowed } = await import("../file-access");
  const { statSync } = await import("fs");
  let isDirectory = false;
  try {
    isDirectory = statSync(cwd).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) throw new WorkflowError("cwd_not_allowed", `Folder "${cwd}" does not exist`);
  if (!isExistingFilePathAllowed(cwd, await getAllowedFileRoots())) {
    throw new WorkflowError("cwd_not_allowed", `Pi Web may not work in "${cwd}"`, { description: "Add the folder as a project in Pi Web first" });
  }
}

/** Required credentials are assigned and exist (01 §2.3 `missing_credential`). */
function credentialIssues(registry: NodeTypeRegistry, credentials: CredentialRepository, node: WorkflowNode): Issue[] {
  const registered = registry.get(node.type);
  const declared = registered?.definition.credentials ?? [];
  if (!registered || declared.length === 0 || node.disabled) return [];
  const params = withDefaults(registered.definition.properties, node.parameters);
  const issues: Issue[] = [];
  for (const credential of declared) {
    if (!credential.required || !matchesDisplayOptions(credential.displayOptions, params)) continue;
    const reference = node.credentials?.[credential.name];
    if (!reference?.id) {
      issues.push({ nodeName: node.name, severity: "error", code: "missing_credential", message: `"${node.name}" needs a credential` });
      continue;
    }
    const summary = credentials.summary(reference.id);
    if (!summary || summary.type !== credential.name) {
      issues.push({ nodeName: node.name, severity: "error", code: "missing_credential", message: `Credential "${reference.name}" of "${node.name}" does not exist` });
    }
  }
  return issues;
}

/**
 * 06 §2, §5.2: the agent profile exists for the node's folder, and subagents are switched on when
 * the node uses them. Only fixed folders are checked; an expression is resolved when it runs.
 */
function agentIssues(workflow: WorkflowFile, node: WorkflowNode, profiles: (cwd: string) => string[], subagentsEnabled: () => boolean): Issue[] {
  if (node.type !== "pi.agent" || node.disabled) return [];
  const issues: Issue[] = [];
  const cwd = typeof node.parameters.cwd === "string" && !node.parameters.cwd.startsWith("=") ? node.parameters.cwd.trim() : "";
  const subagentNodes = workflow.nodes.filter((candidate) => candidate.type === "pi.subagent" && !candidate.disabled
    && (workflow.connections[candidate.name]?.ai_subagent ?? []).some((targets) => targets?.some((target) => target.node === node.name)));
  const names = cwd ? profiles(cwd) : undefined;
  const profile = typeof node.parameters.agentProfile === "string" ? node.parameters.agentProfile.trim() : "";
  if (profile && names && !names.includes(profile)) {
    issues.push({ nodeName: node.name, severity: "error", code: "missing_agent_profile", message: `Agent profile "${profile}" does not exist or is switched off` });
  }
  for (const subagent of subagentNodes) {
    const name = typeof subagent.parameters.profile === "string" ? subagent.parameters.profile.trim() : "";
    if (name && names && !names.includes(name)) {
      issues.push({ nodeName: subagent.name, severity: "error", code: "missing_agent_profile", message: `Subagent profile "${name}" does not exist or is switched off` });
    }
  }
  const mode = node.parameters.subagents ?? "connected";
  if (mode !== "none" && (mode === "all" || subagentNodes.length) && !subagentsEnabled()) {
    issues.push({ nodeName: node.name, severity: "error", code: "subagents_disabled", message: "This agent uses subagents, but subagents are switched off in Settings › Agents" });
  }
  return issues;
}

function enabledProfileNames(cwd: string): string[] {
  try {
    return listSubagentProfiles(cwd).filter((profile) => profile.enabled).map((profile) => profile.name);
  } catch {
    return [];
  }
}

const UNTRUSTED_TRIGGERS = new Set(["pi.webhook", "pi.fileTrigger", "pi.sessionTrigger"]);

function privilegeProfile(name: string, cwd: string): PrivilegeProfile | undefined {
  try {
    const profile = cwd && !cwd.startsWith("=") ? listSubagentProfiles(cwd).find((entry) => entry.name === name && entry.enabled) : undefined;
    return profile ? { tools: profile.tools, loadExtensions: profile.loadExtensions, ...(profile.mcp ? { mcp: profile.mcp } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

/** 12 §5.2: an agent with write, shell or MCP access that untrusted trigger data reaches. */
function untrustedInputIssues(workflow: WorkflowFile): Issue[] {
  const starts = workflow.nodes.filter((node) => !node.disabled && UNTRUSTED_TRIGGERS.has(node.type)).map((node) => node.name);
  if (starts.length === 0) return [];
  const reachable = reachableFrom(buildGraph(workflow), starts);
  return workflow.nodes
    .filter((node) => node.type === "pi.agent" && !node.disabled && reachable.has(node.name))
    .filter((node) => agentMayWrite(workflow, node, privilegeProfile))
    .map((node) => ({
      nodeName: node.name,
      severity: "warning" as const,
      code: "untrusted_input_to_privileged_agent" as const,
      message: `"${node.name}" gets outside data and may write or run commands; consider the Read-only tools`,
    }));
}

export function createWorkflowService(options: { agentDir?: string; dbPath?: string; registry?: NodeTypeRegistry; assertCwdAllowed?: (cwd: string) => Promise<void>; startTriggers?: boolean; isProjectTrusted?: (cwd: string) => boolean; loadPlugins?: boolean } = {}): WorkflowService {
  const agentDir = options.agentDir ?? getAgentDir();
  const db = openWorkflowDb(options.dbPath ?? workflowsDbPath(agentDir));
  let registry = options.registry ?? createBuiltinRegistry();
  let plugins: LoadedPlugin[] = [];
  const executions = new ExecutionRepository(db);
  const settings = new SettingsRepository(db);
  const credentials = new CredentialRepository(db, { agentDir, resolveType: (name) => registry.credentialType(name) });
  const validate = (workflow: WorkflowFile, validateOptions: { forActivation?: boolean } = {}) => [
    ...validateWorkflow(workflow, registry, {
      ...validateOptions,
      nodeChecks: [
        (node) => credentialIssues(registry, credentials, node),
        (node, current) => agentIssues(current, node, enabledProfileNames, isBuiltInSubagentsEnabled),
      ],
    }),
    ...untrustedInputIssues(workflow),
  ];
  const store: WorkflowStore = new WorkflowStore(db, {
    dir: workflowsDir(agentDir),
    trashDir: workflowsTrashDir(agentDir),
    registry: () => registry,
    validate,
    isProjectTrusted: options.isProjectTrusted ?? ((cwd) => getProjectTrustStatus(cwd, agentDir).decision === true),
  });


  /** A project workflow runs only in a trusted project (12 §4), also when started by hand. */
  const assertTrusted = (workflowId: string) => {
    const issue = store.trustIssue(workflowId);
    if (issue) throw new WorkflowError("project_not_trusted", issue.message);
  };

  const publish = (event: ExecutionEvent) => {
    if (event.type === "node_progress" && event.progress.kind === "agent_run") {
      const progress = event.progress;
      try {
        executions.upsertAgentRun({
          executionId: event.executionId,
          nodeName: event.node,
          runIndex: event.runIndex,
          itemIndex: progress.itemIndex,
          sessionId: progress.sessionId,
          sessionPath: progress.sessionPath,
          status: progress.status,
          ...(progress.provider ? { provider: progress.provider } : {}),
          ...(progress.modelId ? { modelId: progress.modelId } : {}),
          costUsd: progress.costUsd,
          tokensInput: progress.tokensInput,
          tokensOutput: progress.tokensOutput,
          startedAt: progress.startedAt,
          ...(progress.stoppedAt ? { stoppedAt: progress.stoppedAt } : {}),
        });
      } catch (error) {
        console.error("[workflow] could not record agent run:", error instanceof Error ? error.message : error);
      }
    }
    if (event.type === "node_progress" && event.progress.kind === "resolved_profile") {
      // The profile as the agent ran it, frozen with the execution (06 §2).
      try {
        const current = executions.getData(event.executionId)?.resolvedProfiles ?? {};
        executions.setResolvedProfiles(event.executionId, { ...current, [event.node]: event.progress.profile });
      } catch (error) {
        console.error("[workflow] could not record the agent profile:", error instanceof Error ? error.message : error);
      }
      return;
    }
    publishExecutionEvent(event);
  };

  const manager = new ExecutionManager({
    executions,
    registry: () => registry,
    settings: () => settings.get(),
    variables: () => settings.variableMap(),
    environment: () => allowedEnvironment(),
    publish,
    saveStaticData: (workflowId, staticData) => {
      try {
        store.saveStaticData(workflowId, staticData);
      } catch (error) {
        console.error(`[workflow] could not save static data of ${workflowId}:`, error instanceof Error ? error.message : error);
      }
    },
    assertCwdAllowed: options.assertCwdAllowed ?? assertCwdAllowed,
    resolveCredential: (id) => {
      const { summary, data } = credentials.decrypt(id);
      return { id: summary.id, name: summary.name, type: summary.type, data };
    },
    saveCredentialData: (id, data) => {
      try {
        credentials.update(id, { data });
      } catch (error) {
        console.error(`[workflow] could not save the refreshed credential ${id}:`, error instanceof Error ? error.message : error);
      }
    },
    loadWorkflow: (id) => {
      assertTrusted(id);
      return store.get(id);
    },
    subWorkflowInput: mapSubWorkflowInput,
    binary: new BinaryStore(workflowDataDir(agentDir)),
    onFinished: (summary, result, input) => onFinished(summary, result, input),
  });

  const evaluations = new EvaluationRepository(db);
  registerEvaluationDatasets((workflowId) => evaluations.dataset(workflowId).rows);
  const evaluationHost = {
    evaluations,
    run: (input: Parameters<typeof manager.start>[0]) => manager.start(input),
    stop: (executionId: string) => void manager.stop(executionId),
  };
  registerAgentPersistence({ db, executions, store, run: (input) => manager.start(input), stop: (id) => manager.stop(id), providerRateLimits: () => Object.fromEntries(Object.entries(settings.get().providerRateLimits).map(([provider, limit]) => [provider, limit.requestsPerMinute])) });

  const triggers = new TriggerManager({
    db,
    lockPath: workflowsLockPath(agentDir),
    workflowsDir: workflowsDir(agentDir),
    watchDirs: () => store.watchedDirs(),
    resolveCredential: (id) => {
      const { summary, data } = credentials.decrypt(id);
      return { id: summary.id, name: summary.name, type: summary.type, data };
    },
    saveCredentialData: (id, data) => credentials.update(id, { data }),
    registry: () => registry,
    load: (id) => store.get(id),
    listActive: () => store.list({ active: true }).map((row) => row.id),
    setActive: (id, active) => store.setActive(id, active),
    syncIndex: () => store.syncIndex(),
    validateForActivation: (workflow) => {
      const trust = store.trustIssue(workflow.id);
      return [...(trust ? [trust] : []), ...validate(workflow, { forActivation: true })];
    },
    start: (input) => manager.start(input),
    isWorkflowBusy: (id) => manager.isWorkflowBusy(id),
    assertPathAllowed: options.assertCwdAllowed ?? assertCwdAllowed,
    audit: (action, details) => executions.audit(action, details),
    timezone: () => settings.get().timezone,
    agentMayWrite: (workflow, node) => agentMayWrite(workflow, node, privilegeProfile),
    // The lock's holder recovers queued and crashed runs and prunes (at start or after a takeover).
    onReady: () => onTriggersReady(),
  });

  /** Error workflow (02 §7) and push notifications (01 §2.2 `notify`). */
  function onFinished(summary: ExecutionSummary, result: RunResult, input: StartExecutionInput): void {
    const automatic = input.mode !== "manual" && input.mode !== "builder_test" && input.mode !== "evaluation";
    const errorWorkflowId = input.workflow.settings.errorWorkflow;
    if (summary.status === "error" && automatic && input.mode !== "error" && input.mode !== "integrated" && errorWorkflowId) {
      startErrorWorkflow(errorWorkflowId, summary, result, input);
    }
    const notify = input.workflow.settings.notify ?? "onError";
    if (automatic && input.mode !== "integrated" && (notify === "always" || (notify === "onError" && summary.status === "error"))) {
      void import("../web-push").then(({ notifyWorkflow }) => notifyWorkflow({
        title: summary.status === "error" ? `${input.workflow.name} failed` : `${input.workflow.name} finished`,
        body: summary.errorMessage ?? summary.status,
        url: `/workflows/${encodeURIComponent(input.workflow.id)}/executions/${encodeURIComponent(summary.id)}`,
        tag: `pi-workflow:${input.workflow.id}:${summary.id}`,
      })).catch((error: unknown) => console.error("[pi-web:workflow] push failed:", error instanceof Error ? error.message : error));
    }
  }

  function startErrorWorkflow(targetId: string, summary: ExecutionSummary, result: RunResult, input: StartExecutionInput): void {
    try {
      const target = store.get(targetId);
      const trigger = target?.nodes.find((node) => !node.disabled && node.type === "pi.errorTrigger");
      if (!target || !trigger) {
        console.warn(`[pi-web:workflow] wf=${input.workflow.id} error workflow ${targetId} is missing or has no Error Trigger`);
        return;
      }
      const base = configuredBaseUrl(settings.get().publicUrl);
      manager.start({
        workflow: structuredClone(target),
        mode: "error",
        triggerNode: trigger.name,
        triggerItems: [{
          json: {
            execution: {
              id: summary.id,
              url: `${base}/workflows/${encodeURIComponent(input.workflow.id)}/executions/${encodeURIComponent(summary.id)}`,
              retryOf: summary.retryOf ?? null,
              error: { message: result.error?.message ?? summary.errorMessage ?? "Error", ...(result.error?.node ? { node: result.error.node } : {}), ...(result.error?.code ? { code: result.error.code } : {}) },
              lastNodeExecuted: result.lastNodeExecuted ?? null,
              mode: input.mode,
            },
            workflow: { id: input.workflow.id, name: input.workflow.name },
            trigger: { node: input.triggerNode ?? null },
          },
        }],
      });
    } catch (error) {
      console.error(`[pi-web:workflow] wf=${input.workflow.id} could not start the error workflow:`, error instanceof Error ? error.message : error);
    }
  }

  /** 02 §8 steps 2, 4, 5: requeue `new`, auto-resume crashed runs that allow it, tell the owner. */
  function recover(crashedIds: readonly string[] = []): { requeued: number; resumed: number } {
    let requeued = 0;
    for (const queued of executions.queued()) {
      const data = executions.getData(queued.id);
      if (!data) continue;
      try {
        manager.start({
          workflow: data.workflow,
          mode: queued.mode,
          existingExecutionId: queued.id,
          ...(queued.triggerNode ? { triggerNode: queued.triggerNode } : {}),
          ...(data.triggerPayload ? { triggerItems: data.triggerPayload } : {}),
          ...(queued.customData ? { customData: queued.customData } : {}),
          ...(queued.retryOf ? { retryOf: queued.retryOf } : {}),
        });
        requeued += 1;
      } catch (error) {
        console.error(`[pi-web:workflow] exec=${queued.id} could not be requeued:`, error instanceof Error ? error.message : error);
      }
    }
    let resumed = 0;
    const withStack = new Set(executions.crashedWithStack(crashedIds));
    for (const id of crashedIds) {
      const summary = executions.get(id);
      const data = executions.getData(id);
      if (!summary || !data || !withStack.has(id)) continue;
      const options = effectiveSettings(data.workflow.settings);
      if (!options.autoResumeCrashed || !options.saveExecutionProgress) continue;
      const persisted = data.stack as { stack?: StackEntry[]; waiting?: WaitingEntry[] } | undefined;
      if (!persisted?.stack?.length && !persisted?.waiting?.length) continue;
      try {
        manager.start({
          workflow: data.workflow,
          mode: "retry",
          retryOf: id,
          ...(summary.triggerNode ? { triggerNode: summary.triggerNode } : {}),
          resume: { runData: data.runData, stack: persisted.stack ?? [], waiting: persisted.waiting ?? [] },
        });
        executions.audit("execution_auto_resumed", { workflowId: summary.workflowId, executionId: id });
        resumed += 1;
      } catch (error) {
        console.error(`[pi-web:workflow] exec=${id} could not resume:`, error instanceof Error ? error.message : error);
      }
    }
    // One notice for the interrupted runs whose workflows want notifications (02 §8 step 5).
    const notified = crashedIds.map((id) => executions.get(id)).filter((summary): summary is ExecutionSummary => Boolean(summary))
      .filter((summary) => (executions.getData(summary.id)?.workflow.settings.notify ?? "onError") !== "never");
    if (notified.length) {
      void import("../web-push").then(({ notifyWorkflow }) => notifyWorkflow({
        title: `${notified.length} workflow execution${notified.length === 1 ? "" : "s"} interrupted`,
        body: `Pi Web stopped while they ran${resumed ? `; ${resumed} resumed` : ""}.`,
        url: "/workflows/executions",
        tag: "pi-workflow:crashed",
      })).catch(() => undefined);
    }
    return { requeued, resumed };
  }

  async function prune(now = Date.now()): Promise<{ executions: number; versions: number; audit: number; sessions: number }> {
    const current = settings.get();
    const { ids, sessionIds } = executions.prune({ maxAgeDays: current.pruneMaxAgeDays, maxCount: current.pruneMaxCount, now });
    const binary = new BinaryStore(workflowDataDir(agentDir));
    for (const id of ids) {
      try {
        binary.remove(id);
      } catch {
        // a missing folder is fine
      }
    }
    const versions = store.pruneVersions(current.versionsMaxPerWorkflow);
    const audit = executions.pruneAudit(90, now);
    let sessions = 0;
    if (current.pruneAgentSessions && sessionIds.length) {
      try {
        const { deleteSessions } = await import("../session-delete");
        const result = await deleteSessions(sessionIds, { keepRunning: true });
        sessions = (result as { deleted?: unknown[] }).deleted?.length ?? 0;
      } catch (error) {
        console.error("[pi-web:workflow] could not delete pruned sessions:", error instanceof Error ? error.message : error);
      }
    }
    try {
      db.exec("PRAGMA incremental_vacuum");
    } catch {
      // vacuum is best effort
    }
    if (ids.length || versions || sessions) executions.audit("pruned", { data: { executions: ids.length, versions, audit, sessions } });
    return { executions: ids.length, versions, audit, sessions };
  }

  let maintenanceTimer: ReturnType<typeof setInterval> | undefined;
  let crashedAtBoot: string[] = [];
  function onTriggersReady(): void {
    // Runs that crashed while another process held the lock are marked now.
    const crashed = [...crashedAtBoot, ...executions.markCrashed().map((summary) => summary.id)];
    crashedAtBoot = [];
    recover(crashed);
    void prune().catch((error: unknown) => console.error("[pi-web:workflow] pruning failed:", error instanceof Error ? error.message : error));
    if (maintenanceTimer) return;
    maintenanceTimer = setInterval(() => {
      if (triggers.status !== "ready") return;
      void prune().catch((error: unknown) => console.error("[pi-web:workflow] pruning failed:", error instanceof Error ? error.message : error));
    }, 60 * 60_000);
    maintenanceTimer.unref?.();
  }

  let started: Promise<void> = Promise.resolve();
  const service: WorkflowService = {
    agentDir,
    db,
    get registry() {
      return registry;
    },
    get plugins() {
      return plugins;
    },
    store,
    executions,
    settings,
    manager,
    credentials,
    triggers,
    evaluations,
    evaluate: (workflowId) => {
      const runId = startEvaluation(evaluationHost, store.require(workflowId));
      executions.audit("evaluation_started", { workflowId, data: { runId } });
      return runId;
    },
    cancelEvaluation: (runId) => cancelEvaluation(evaluationHost, runId),
    status: "starting",
    get started() {
      return started;
    },
    validate,
    assertCwdAllowed: options.assertCwdAllowed ?? assertCwdAllowed,
    run: (input) => {
      assertTrusted(input.workflow.id);
      return manager.start(input);
    },
    recover,
    prune,
    reloadPlugins: async (dirs) => {
      const next = createBuiltinRegistry();
      const loaded: LoadedPlugin[] = [];
      for (const dir of dirs) loaded.push(await loadWorkflowPlugin(dir, next));
      const before = new Set(registry.list().filter((entry) => entry.source === "plugin").map((entry) => entry.type));
      const after = new Set(next.list().filter((entry) => entry.source === "plugin").map((entry) => entry.type));
      // Running executions keep the registry they started with (the runner holds it).
      registry = next;
      plugins = loaded;
      for (const failed of loaded.filter((plugin) => plugin.errors.length)) {
        console.error(`[pi-web:workflow] plugin ${failed.name} not loaded: ${failed.errors.join("; ")}`);
      }
      // Workflows whose plugin types came, went or changed are activated again (or fail with placeholders).
      for (const row of store.list({ active: true })) {
        const workflow = store.get(row.id);
        if (!workflow?.nodes.some((node) => before.has(node.type) || after.has(node.type) || !next.has(node.type))) continue;
        await triggers.onSaved(workflow).catch((error: unknown) => {
          console.error(`[pi-web:workflow] wf=${row.id} could not be activated after the plugin reload:`, error instanceof Error ? error.message : error);
        });
      }
      executions.audit("plugins_reloaded", { data: loaded.map((plugin) => ({ name: plugin.name, types: plugin.nodeTypes.length, errors: plugin.errors.length })) });
      return loaded;
    },
    syncPlugins: async () => {
      const { discoverWorkflowPlugins } = await import("./plugins/discover");
      const found = await discoverWorkflowPlugins(agentDir);
      const loaded = await service.reloadPlugins(found.map((entry) => entry.dir));
      for (const plugin of loaded) {
        const origin = found.find((entry) => entry.dir === plugin.dir);
        if (origin) Object.assign(plugin, { origin: origin.origin, ...(origin.source ? { source: origin.source } : {}) });
      }
      return loaded;
    },
    close: async () => {
      if (maintenanceTimer) clearInterval(maintenanceTimer);
      manager.close();
      await triggers.close();
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch {
        // an in-memory database has no WAL
      }
      db.close();
    },
  };

  registerBuilderService(service);
  try {
    evaluations.markInterrupted();
    store.syncIndex();
    const crashed = executions.markCrashed();
    if (crashed.length) console.warn(`[workflow] ${crashed.length} execution(s) were interrupted by a restart`);
    manager.startHeartbeat();
    manager.startWaitSweeper();
    service.status = "ready";
    // Lock, then activate the active workflows (07 §1.1); routes answer meanwhile. The owner of the
    // lock recovers queued and crashed runs and prunes; a passive process leaves them alone.
    crashedAtBoot = crashed.map((summary) => summary.id);
    // Plugins load before the triggers start, so active workflows with plugin nodes activate at once.
    const plugins = options.loadPlugins
      ? service.syncPlugins().then(() => undefined, (error: unknown) => {
        console.error("[pi-web:workflow] the workflow plugins could not load:", error instanceof Error ? error.message : error);
      })
      : Promise.resolve();
    if (options.startTriggers !== false) {
      started = plugins.then(() => triggers.start()).catch((error: unknown) => {
        console.error("[pi-web:workflow] the trigger manager could not start:", error instanceof Error ? error.message : error);
      });
    } else {
      started = plugins;
    }
  } catch (error) {
    service.status = error instanceof MigrationError ? "migration_failed" : "error";
    console.error("[workflow] start failed:", error instanceof Error ? error.message : error);
  }
  return service;
}

/** Health status: the service's, or `passive` while another process runs the triggers. */
export function workflowHealthStatus(service: WorkflowService): WorkflowServiceStatus {
  if (service.status !== "ready" && service.status !== "passive") return service.status;
  if (service.triggers.status === "passive") return "passive";
  if (service.triggers.status === "starting") return "starting";
  return "ready";
}

/** The process-wide service for the current agent dir (PI_CODING_AGENT_DIR may change in tests). */
export function getWorkflowService(): WorkflowService {
  const scope = globalThis as ServiceScope;
  const agentDir = getAgentDir();
  const existing = scope[SERVICE_KEY];
  if (existing && existing.agentDir === agentDir) return existing.service;
  if (existing) void existing.service.close();
  const service = createWorkflowService({ agentDir, loadPlugins: true });
  scope[SERVICE_KEY] = { agentDir, service };
  return service;
}

export async function resetWorkflowServiceForTests(): Promise<void> {
  const scope = globalThis as ServiceScope;
  const existing = scope[SERVICE_KEY];
  delete scope[SERVICE_KEY];
  await existing?.service.close();
}
