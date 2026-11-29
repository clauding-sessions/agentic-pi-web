// [agentic-fork] The workflow service: one per process, kept on globalThis so dev HMR does not
// start a second one (pattern of the registry in lib/rpc-manager.ts). Routes and the
// instrumentation hook reach everything through getWorkflowService().

import type { DatabaseSync } from "node:sqlite";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { publishExecutionEvent } from "./engine/events";
import { ExecutionManager, type StartExecutionInput } from "./engine/manager";
import { ExecutionRepository } from "./db/executions";
import { openWorkflowDb } from "./db/index";
import { allowedEnvironment, SettingsRepository } from "./db/settings";
import { WorkflowError } from "./errors";
import { createBuiltinRegistry } from "./nodes/index";
import { workflowsDbPath, workflowsDir, workflowsTrashDir } from "./paths";
import type { NodeTypeRegistry } from "./registry";
import { WorkflowStore } from "./store";
import type { ExecutionEvent, Issue, WorkflowFile } from "./types";
import { validateWorkflow } from "./validate";

export type WorkflowServiceStatus = "starting" | "ready" | "migration_failed" | "error";

export interface WorkflowService {
  readonly agentDir: string;
  readonly db: DatabaseSync;
  readonly registry: NodeTypeRegistry;
  readonly store: WorkflowStore;
  readonly executions: ExecutionRepository;
  readonly settings: SettingsRepository;
  readonly manager: ExecutionManager;
  status: WorkflowServiceStatus;
  validate(workflow: WorkflowFile, options?: { forActivation?: boolean }): Issue[];
  run(input: StartExecutionInput): { executionId: string; done: ReturnType<ExecutionManager["start"]>["done"] };
  close(): void;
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

export function createWorkflowService(options: { agentDir?: string; dbPath?: string; registry?: NodeTypeRegistry; assertCwdAllowed?: (cwd: string) => Promise<void> } = {}): WorkflowService {
  const agentDir = options.agentDir ?? getAgentDir();
  const db = openWorkflowDb(options.dbPath ?? workflowsDbPath(agentDir));
  const registry = options.registry ?? createBuiltinRegistry();
  const executions = new ExecutionRepository(db);
  const settings = new SettingsRepository(db);
  const validate = (workflow: WorkflowFile, validateOptions: { forActivation?: boolean } = {}) =>
    validateWorkflow(workflow, registry, validateOptions);
  const store = new WorkflowStore(db, {
    dir: workflowsDir(agentDir),
    trashDir: workflowsTrashDir(agentDir),
    registry: () => registry,
    validate,
  });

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
  });

  const service: WorkflowService = {
    agentDir,
    db,
    registry,
    store,
    executions,
    settings,
    manager,
    status: "starting",
    validate,
    run: (input) => manager.start(input),
    close: () => {
      manager.close();
      db.close();
    },
  };

  try {
    store.syncIndex();
    const crashed = executions.markCrashed();
    if (crashed.length) console.warn(`[workflow] ${crashed.length} execution(s) were interrupted by a restart`);
    manager.startHeartbeat();
    service.status = "ready";
  } catch (error) {
    service.status = "error";
    console.error("[workflow] start failed:", error instanceof Error ? error.message : error);
  }
  return service;
}

/** The process-wide service for the current agent dir (PI_CODING_AGENT_DIR may change in tests). */
export function getWorkflowService(): WorkflowService {
  const scope = globalThis as ServiceScope;
  const agentDir = getAgentDir();
  const existing = scope[SERVICE_KEY];
  if (existing && existing.agentDir === agentDir) return existing.service;
  if (existing) existing.service.close();
  const service = createWorkflowService({ agentDir });
  scope[SERVICE_KEY] = { agentDir, service };
  return service;
}

export function resetWorkflowServiceForTests(): void {
  const scope = globalThis as ServiceScope;
  scope[SERVICE_KEY]?.service.close();
  delete scope[SERVICE_KEY];
}
