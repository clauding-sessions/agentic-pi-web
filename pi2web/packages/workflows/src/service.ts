// The workflow service: database, store, execution manager, triggers and plugins for one data
// folder. The server creates one per process and hands it a host (host.ts) for everything
// outside the engine: allowed folders, project trust, agent profiles, push, sessions.

import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { agentMayWrite } from "./agent/privileges.ts";
import { registerAgentPersistence } from "./agent/session.ts";
import { cancelEvaluation, EvaluationRepository, startEvaluation } from "./evaluations.ts";
import { registerEvaluationDatasets } from "./nodes/evaluation.ts";
import { CredentialRepository } from "./credentials/store.ts";
import { publishExecutionEvent } from "./engine/events.ts";
import { ExecutionManager } from "./engine/manager.ts";
import type { StartExecutionInput } from "./engine/execution-types.ts";
import { ExecutionRepository } from "./db/executions.ts";
import { AuditLog } from "./db/audit-log.ts";
import { AgentRunRepository } from "./db/agent-runs.ts";
import { MigrationError, openWorkflowDb } from "./db/index.ts";
import { allowedEnvironment, SettingsRepository } from "./db/settings.ts";
import { WorkflowError } from "./errors.ts";
import { denyAllFolders, registerWorkflowHost, type WorkflowHost } from "./host.ts";
import { createBuiltinRegistry } from "./nodes/index.ts";
import { mapSubWorkflowInput } from "./nodes/workflow-calls.ts";
import { workflowDataDir, workflowsDbPath, workflowsDir, workflowsLockPath, workflowsTrashDir } from "./paths.ts";
import { BinaryStore } from "./engine/binary.ts";
import type { NodeTypeRegistry } from "./registry.ts";
import type { LoadedPlugin } from "./plugins/loader.ts";
import { PluginProcess } from "./plugins/process/plugin-process.ts";
import { protectFromCode } from "./code/code-sandbox.ts";
import { agentIssues, credentialIssues, enabledProfileNames, privilegeProfile, untrustedInputIssues } from "./service-checks.ts";
import { recordNodeProgress } from "./service-progress.ts";
import { createRecovery } from "./service-recovery.ts";
import { WorkflowStore } from "./store.ts";
import { TriggerManager } from "./triggers/manager.ts";
import type { ExecutionEvent, Issue, WorkflowFile } from "./types.ts";
import { validateWorkflow } from "./validate.ts";

export type WorkflowServiceStatus = "starting" | "ready" | "passive" | "migration_failed" | "error";

export interface WorkflowService {
  readonly agentDir: string;
  readonly db: DatabaseSync;
  readonly registry: NodeTypeRegistry;
  readonly store: WorkflowStore;
  readonly executions: ExecutionRepository;
  readonly auditLog: AuditLog;
  readonly agentRuns: AgentRunRepository;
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
  /** Pi2Web's file allow-list for a folder a workflow uses (agents, project workflows). */
  assertCwdAllowed(cwd: string): Promise<void>;
  run(input: StartExecutionInput): ReturnType<ExecutionManager["start"]>;
  /** Boot recovery (02 §8): queued executions start again, crashed ones resume where allowed. */
  recover(crashedIds?: readonly string[]): { requeued: number; resumed: number };
  /** Rebuilds the registry from the built-ins and these plugin packages (11 §4); active workflows that use plugin types are activated again with the new modules. */
  reloadPlugins(dirs: readonly string[]): Promise<LoadedPlugin[]>;
  /** Finds the plugin packages (bundled, Settings › Plugins; the host's discoverPlugins) and reloads them (P7). */
  syncPlugins(): Promise<LoadedPlugin[]>;
  readonly plugins: readonly LoadedPlugin[];
  /** Pruning (01 §5): executions, their files, versions, audit; returns what went. */
  prune(now?: number): Promise<{ executions: number; versions: number; audit: number; sessions: number }>;
  close(): Promise<void>;
}

export interface WorkflowServiceOptions {
  /** The folder that holds workflows.db, the workflow files, the key and the binary data. */
  agentDir: string;
  dbPath?: string;
  registry?: NodeTypeRegistry;
  host?: WorkflowHost;
  startTriggers?: boolean;
  /** Loads the plugin packages the host discovers before the triggers start. */
  loadPlugins?: boolean;
}

export function createWorkflowService(options: WorkflowServiceOptions): WorkflowService {
  const { agentDir } = options;
  const host = options.host ?? {};
  const assertCwdAllowed = host.assertCwdAllowed ?? denyAllFolders;
  // The Code node's sandbox hides Pi2Web's state (keys, credentials, the database) too (T11.1/3).
  protectFromCode([agentDir, dirname(options.dbPath ?? workflowsDbPath(agentDir))]);
  const db = openWorkflowDb(options.dbPath ?? workflowsDbPath(agentDir));
  let registry = options.registry ?? createBuiltinRegistry();
  let plugins: LoadedPlugin[] = [];
  // Plugin code runs in a process of its own (T9.5/3, W4); after a crash it starts again and the last load is repeated.
  let lastLoad: (() => Promise<unknown>) | undefined;
  const pluginProcess = new PluginProcess({
    onRestart: () => {
      void lastLoad?.().catch((error: unknown) => console.error("[pi2web:workflow] the workflow plugins could not load again:", error instanceof Error ? error.message : error));
    },
  });
  const executions = new ExecutionRepository(db);
  const auditLog = new AuditLog(db);
  const agentRuns = new AgentRunRepository(db);
  const settings = new SettingsRepository(db);
  const credentials = new CredentialRepository(db, { agentDir, resolveType: (name) => registry.credentialType(name) });
  const validate = (workflow: WorkflowFile, validateOptions: { forActivation?: boolean } = {}) => [
    ...validateWorkflow(workflow, registry, {
      ...validateOptions,
      nodeChecks: [
        (node) => credentialIssues(registry, credentials, node),
        (node, current) => agentIssues(current, node, (cwd) => enabledProfileNames(host, cwd), () => host.subagentsEnabled?.() ?? false),
      ],
    }),
    ...untrustedInputIssues(host, workflow, registry),
  ];
  const store: WorkflowStore = new WorkflowStore(db, {
    dir: workflowsDir(agentDir),
    trashDir: workflowsTrashDir(agentDir),
    registry: () => registry,
    validate,
    isProjectTrusted: (cwd) => host.isProjectTrusted?.(cwd) ?? false,
  });
  const resolveCredential = (id: string) => {
    const { summary, data } = credentials.decrypt(id);
    return { id: summary.id, name: summary.name, type: summary.type, data };
  };

  /** A project workflow runs only in a trusted project (12 §4), also when started by hand. */
  const assertTrusted = (workflowId: string) => {
    const issue = store.trustIssue(workflowId);
    if (issue) throw new WorkflowError("project_not_trusted", issue.message);
  };

  const publish = (event: ExecutionEvent) => {
    if (recordNodeProgress(event, { executions, agentRuns })) return;
    publishExecutionEvent(event);
  };

  const recovery = createRecovery({ host, store, executions, auditLog, manager: () => manager });
  const manager: ExecutionManager = new ExecutionManager({
    executions,
    auditLog,
    registry: () => registry,
    // Resume links: P2W_PUBLIC_URL, then the setting, then the public listener's own address.
    settings: () => {
      const current = settings.get();
      return current.publicUrl ? current : { ...current, publicUrl: host.publicBaseUrl?.() ?? "" };
    },
    variables: () => settings.variableMap(),
    environment: () => allowedEnvironment(),
    publish,
    saveStaticData: (workflowId, staticData) => {
      try {
        store.saveStaticData(workflowId, staticData);
      } catch (error) {
        console.error(`[pi2web:workflow] could not save static data of ${workflowId}:`, error instanceof Error ? error.message : error);
      }
    },
    assertCwdAllowed,
    resolveCredential,
    saveCredentialData: (id, data) => {
      try {
        credentials.update(id, { data });
      } catch (error) {
        console.error(`[pi2web:workflow] could not save the refreshed credential ${id}:`, error instanceof Error ? error.message : error);
      }
    },
    loadWorkflow: (id) => {
      assertTrusted(id);
      return store.get(id);
    },
    subWorkflowInput: mapSubWorkflowInput,
    binary: new BinaryStore(workflowDataDir(agentDir)),
    onFinished: (summary, result, input) => recovery.onFinished(summary, result, input),
  });

  const evaluations = new EvaluationRepository(db);
  registerEvaluationDatasets((workflowId) => evaluations.dataset(workflowId).rows);
  const evaluationHost = {
    evaluations,
    run: (input: Parameters<typeof manager.start>[0]) => manager.start(input),
    stop: (executionId: string) => void manager.stop(executionId),
  };
  registerWorkflowHost(host);
  registerAgentPersistence({ db, executions, store, run: (input) => manager.start(input), stop: (id) => manager.stop(id), providerRateLimits: () => Object.fromEntries(Object.entries(settings.get().providerRateLimits).map(([provider, limit]) => [provider, limit.requestsPerMinute])) });

  const triggers = new TriggerManager({
    db,
    lockPath: workflowsLockPath(agentDir),
    workflowsDir: workflowsDir(agentDir),
    watchDirs: () => store.watchedDirs(),
    resolveCredential,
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
    assertPathAllowed: assertCwdAllowed,
    audit: (action, details) => auditLog.record(action, details),
    timezone: () => settings.get().timezone,
    agentMayWrite: (workflow, node) => agentMayWrite(workflow, node, (name, cwd) => privilegeProfile(host, name, cwd)),
    // The lock's holder recovers queued and crashed runs and prunes (at start or after a takeover).
    onReady: () => onTriggersReady(),
  });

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
    const versions = store.versions.prune(current.versionsMaxPerWorkflow);
    const audit = auditLog.prune(90, now);
    let sessions = 0;
    if (current.pruneAgentSessions && sessionIds.length) {
      try {
        sessions = await host.deleteSessions?.(sessionIds) ?? 0;
      } catch (error) {
        console.error("[pi2web:workflow] could not delete pruned sessions:", error instanceof Error ? error.message : error);
      }
    }
    try {
      db.exec("PRAGMA incremental_vacuum");
    } catch {
      // vacuum is best effort
    }
    if (ids.length || versions || sessions) auditLog.record("pruned", { data: { executions: ids.length, versions, audit, sessions } });
    return { executions: ids.length, versions, audit, sessions };
  }

  const pruneInBackground = () => {
    void prune().catch((error: unknown) => console.error("[pi2web:workflow] pruning failed:", error instanceof Error ? error.message : error));
  };

  let maintenanceTimer: ReturnType<typeof setInterval> | undefined;
  let crashedAtBoot: string[] = [];
  function onTriggersReady(): void {
    // Runs that crashed while another process held the lock are marked now.
    const crashed = [...crashedAtBoot, ...executions.markCrashed().map((summary) => summary.id)];
    crashedAtBoot = [];
    recovery.recover(crashed);
    pruneInBackground();
    if (maintenanceTimer) return;
    maintenanceTimer = setInterval(() => {
      if (triggers.status === "ready") pruneInBackground();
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
    auditLog,
    agentRuns,
    settings,
    manager,
    credentials,
    triggers,
    evaluations,
    evaluate: (workflowId) => {
      const runId = startEvaluation(evaluationHost, store.require(workflowId));
      auditLog.record("evaluation_started", { workflowId, data: { runId } });
      return runId;
    },
    cancelEvaluation: (runId) => cancelEvaluation(evaluationHost, runId),
    status: "starting",
    get started() {
      return started;
    },
    validate,
    assertCwdAllowed,
    run: (input) => {
      assertTrusted(input.workflow.id);
      return manager.start(input);
    },
    recover: (crashedIds) => recovery.recover(crashedIds),
    prune,
    reloadPlugins: async (dirs) => {
      const next = createBuiltinRegistry();
      lastLoad = () => service.reloadPlugins(dirs);
      const loaded = await pluginProcess.load(dirs, next);
      const before = new Set(registry.list().filter((entry) => entry.source === "plugin").map((entry) => entry.type));
      const after = new Set(next.list().filter((entry) => entry.source === "plugin").map((entry) => entry.type));
      // Running executions keep the registry they started with (the runner holds it).
      registry = next;
      plugins = loaded;
      for (const failed of loaded.filter((plugin) => plugin.errors.length)) {
        console.error(`[pi2web:workflow] plugin ${failed.name} not loaded: ${failed.errors.join("; ")}`);
      }
      // Workflows whose plugin types came, went or changed are activated again (or fail with placeholders).
      for (const row of store.list({ active: true })) {
        const workflow = store.get(row.id);
        if (!workflow?.nodes.some((node) => before.has(node.type) || after.has(node.type) || !next.has(node.type))) continue;
        await triggers.onSaved(workflow).catch((error: unknown) => {
          console.error(`[pi2web:workflow] wf=${row.id} could not be activated after the plugin reload:`, error instanceof Error ? error.message : error);
        });
      }
      auditLog.record("plugins_reloaded", { data: loaded.map((plugin) => ({ name: plugin.name, types: plugin.nodeTypes.length, errors: plugin.errors.length })) });
      return loaded;
    },
    syncPlugins: async () => {
      const found = await host.discoverPlugins?.() ?? [];
      const loaded = await service.reloadPlugins(found.map((entry) => entry.dir));
      lastLoad = () => service.syncPlugins();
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
      pluginProcess.close();
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch {
        // an in-memory database has no WAL
      }
      db.close();
    },
  };

  try {
    evaluations.markInterrupted();
    store.syncIndex();
    const crashed = executions.markCrashed();
    if (crashed.length) console.warn(`[pi2web:workflow] ${crashed.length} execution(s) were interrupted by a restart`);
    manager.startHeartbeat();
    manager.startWaitSweeper();
    service.status = "ready";
    // Lock, then activate the active workflows (07 §1.1); routes answer meanwhile. The owner of the
    // lock recovers queued and crashed runs and prunes; a passive process leaves them alone.
    crashedAtBoot = crashed.map((summary) => summary.id);
    // Plugins load before the triggers start, so active workflows with plugin nodes activate at once.
    const plugins = options.loadPlugins
      ? service.syncPlugins().then(() => undefined, (error: unknown) => {
        console.error("[pi2web:workflow] the workflow plugins could not load:", error instanceof Error ? error.message : error);
      })
      : Promise.resolve();
    if (options.startTriggers !== false) {
      started = plugins.then(() => triggers.start()).catch((error: unknown) => {
        console.error("[pi2web:workflow] the trigger manager could not start:", error instanceof Error ? error.message : error);
      });
    } else {
      started = plugins;
    }
  } catch (error) {
    service.status = error instanceof MigrationError ? "migration_failed" : "error";
    console.error("[pi2web:workflow] start failed:", error instanceof Error ? error.message : error);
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
