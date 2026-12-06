// The engine's agent sessions over pi's RPC (T9.3, PLAN §8 E40): a Pi Agent
// node's session is a session of its own, started by the process manager like
// any chat (sidebar, chat page), but in the workflow pool with a limit of its
// own (Workflows › Settings, T9.3/6), with the resources its node
// chose read from its own file at every start (session-relation.ts). Pi Web
// ran it in-process through the SDK (lib/workflows/agent/session.ts).
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { runGit, addWorktree, removeWorktree } from "@pi2web/git";
import { getAvailableModels, type ModelInfo } from "@pi2web/pi-rpc";
import { PoolWaitTimeout, type ProcessManager, type ServerContext } from "@pi2web/server";
import { computeSessionStats, findSessionFile, readSessionFile, sessionsDir } from "@pi2web/session-files";
import { WORKFLOW_RUN_META_TYPE } from "@pi2web/shared/workflow-session";
import { WorkflowError, type WorkflowService } from "@pi2web/workflows";
import type { ModelRef, PlanProfile, PlanSources } from "@pi2web/workflows/agent/plan";
import { databaseAgentSessionDriver, type AgentSessionDriver, type AgentSessionLike, type AgentStartWait, type CreateAgentSessionInput } from "@pi2web/workflows/agent/session";
import { parseModelReference } from "@pi2web/workflows/nodes/agent-run-input";
import { branchMessages, checkedSessionFile, templateBranch, writeSessionFile } from "./agent-files.ts";
import { RpcAgentSession } from "./agent-session.ts";

export interface AgentDriverDeps {
  ctx: ServerContext;
  /** The models pi can use now (availableModels()). */
  models(): Promise<ModelInfo[]>;
  /** The workflow service that runs the nodes (sub-workflow input schemas). */
  service(): WorkflowService | undefined;
  /** The enabled and disabled agent profiles for a folder, in full (the subagents module's). */
  profiles?(cwd: string, projectTrusted: boolean): PlanProfile[];
  isProjectTrusted(cwd: string): boolean;
  subagentsEnabled(): boolean;
}

const THINKING = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
/** A model pi reads from its command line: no option, no space (as a subagent's, E33). */
const MODEL_ARG = /^[^-\s][^\s]{0,299}$/;
const MODELS_TTL_MS = 10_000;
const PATCH_MAX_BYTES = 32 * 1024 * 1024;
/** Workflow agent processes when the setting cannot be read (Workflows › Settings, T9.3/6). */
const DEFAULT_AGENT_PROCESSES = 5;

/** The models pi can use now (providers with credentials), from the control process; briefly cached. */
export function availableModels(processes: ProcessManager): () => Promise<ModelInfo[]> {
  let models: { at: number; list: Promise<ModelInfo[]> } | undefined;
  return () => {
    if (!models || Date.now() - models.at > MODELS_TTL_MS) {
      const list = processes.control().then((proc) => getAvailableModels(proc.client, { timeoutMs: 30_000 }));
      models = { at: Date.now(), list };
      list.catch(() => (models = undefined));
    }
    return models.list;
  };
}

/** `--model provider/id [--thinking level]`; a reference pi would read as an option is refused. */
export function piModelArgs(model: { provider: string; modelId: string } | undefined, thinkingLevel?: string): string[] {
  if (!model) return [];
  const reference = `${model.provider}/${model.modelId}`;
  if (!MODEL_ARG.test(reference)) throw new WorkflowError("model_unavailable", `Model ${reference} is not available`);
  return ["--model", reference, ...(thinkingLevel && THINKING.has(thinkingLevel) ? ["--thinking", thinkingLevel] : [])];
}

export function createRpcAgentDriver(deps: AgentDriverDeps): AgentSessionDriver {
  const { ctx } = deps;
  const processes = ctx.processes;
  const files = new Map<string, string>();
  const releaseDeadlines = new Map<string, number>();
  const availableModels = deps.models;

  const fileOf = async (sessionId: string): Promise<string | undefined> => {
    const live = processes.get(sessionId)?.sessionFile ?? files.get(sessionId);
    if (live) return live;
    const found = await findSessionFile(await sessionsDir(ctx.config), sessionId).catch(() => undefined);
    return found?.path;
  };

  const modelArgs = (input: CreateAgentSessionInput): string[] => piModelArgs(input.model, input.thinkingLevel);

  // Agent nodes' processes have a limit of their own; a start over it waits (T9.3/6).
  processes.workflowPool.setLimit(() => deps.service()?.settings.get().maxAgentProcesses ?? DEFAULT_AGENT_PROCESSES);

  /**
   * Starts pi on a session file in the workflow pool. A `fresh` file (one the server just wrote,
   * nothing ran in it) goes again when pi does not start; a remembered session's stays.
   */
  const start = async (sessionId: string, cwd: string, sessionFile: string, args: string[], wait: AgentStartWait | undefined, fresh: boolean): Promise<AgentSessionLike> => {
    files.set(sessionId, sessionFile);
    try {
      const proc = await processes.open({ sessionFile, cwd, sessionId, args, ...(wait ? { pool: wait } : {}) });
      return new RpcAgentSession(processes, proc, sessionFile);
    } catch (error) {
      if (fresh) {
        files.delete(sessionId);
        await rm(sessionFile, { force: true }).catch(() => undefined);
      }
      if (error instanceof PoolWaitTimeout && wait) {
        throw new WorkflowError("agent_timeout", "No workflow agent process became free within the node's time limit (Workflows › Settings › Agent processes)");
      }
      throw error;
    }
  };

  const driver: AgentSessionDriver = {
    ...databaseAgentSessionDriver,
    async checkModel(model) {
      const list = await availableModels().catch(() => undefined);
      return list ? list.some((m) => m.provider === model.provider && m.id === model.modelId) : undefined;
    },
    async createSession(input) {
      const sessionId = randomUUID();
      const args = modelArgs(input);
      const sessionFile = await writeSessionFile(ctx.config, {
        sessionId,
        cwd: input.cwd,
        title: input.title,
        meta: { customType: WORKFLOW_RUN_META_TYPE, data: input.meta },
        ...(input.toolNames !== undefined && !input.meta.resourceSnapshot ? { toolNames: input.toolNames } : {}),
      });
      return start(sessionId, input.cwd, sessionFile, args, input.wait, true);
    },
    hasUnsettledSubagents: (sessionId) => processes.activeSubagents().some((run) => run.parentSessionId === sessionId),
    isWatched: (sessionId) => (processes.get(sessionId)?.watchers ?? 0) > 0,
    async loadPlanSources(cwd) {
      const trusted = deps.isProjectTrusted(cwd);
      const profiles = (deps.profiles?.(cwd, trusted) ?? []).filter((profile) => profile.enabled);
      const available = await availableModels().catch(() => [] as ModelInfo[]);
      const service = deps.service();
      return {
        profile: (name) => profiles.find((profile) => profile.name === name),
        resolveModel: (reference) => resolveModel(reference, available),
        workflowInputSchema: (workflowId) => {
          const workflow = service?.store.get(workflowId);
          const trigger = workflow?.nodes.find((node) => node.type === "pi.executeWorkflowTrigger" && !node.disabled);
          if (!trigger) return undefined;
          const fields = (trigger.parameters.fields as { values?: { name?: string; type?: string }[] } | undefined)?.values ?? [];
          if (trigger.parameters.inputSource !== "fields" || fields.length === 0) return { type: "object", additionalProperties: true };
          const jsonType = (type: string | undefined) => (type && ["number", "boolean", "array", "object", "string"].includes(type) ? type : undefined);
          return {
            type: "object",
            properties: Object.fromEntries(fields.filter((field) => field.name).map((field) => [field.name, jsonType(field.type) ? { type: jsonType(field.type) } : {}])),
          };
        },
        subagentsEnabled: () => deps.subagentsEnabled(),
      } satisfies PlanSources;
    },
    async openSession(sessionId, sessionFile, wait) {
      const checked = await checkedSessionFile(ctx.config, sessionId, sessionFile);
      if (!checked) throw new WorkflowError("session_start_failed", "The remembered session is gone");
      const live = processes.get(sessionId);
      if (live) return new RpcAgentSession(processes, live, checked.path);
      return start(sessionId, checked.cwd, checked.path, [], wait, false);
    },
    async forkTemplate(templateSessionId, input) {
      const template = /^[\w-]{1,128}$/.test(templateSessionId) ? await findSessionFile(await sessionsDir(ctx.config), templateSessionId).catch(() => undefined) : undefined;
      if (!template) throw new WorkflowError("invalid_parameter", `Template session "${templateSessionId}" was not found`);
      const sessionId = randomUUID();
      const args = modelArgs(input);
      const sessionFile = await writeSessionFile(ctx.config, {
        sessionId,
        cwd: input.cwd,
        title: input.title,
        meta: { customType: WORKFLOW_RUN_META_TYPE, data: input.meta },
        copied: await templateBranch(template.path),
      });
      return start(sessionId, input.cwd, sessionFile, args, input.wait, true);
    },
    async sessionUsage(sessionId) {
      const path = await fileOf(sessionId);
      if (!path) return null;
      const stats = computeSessionStats((await readSessionFile(path).catch(() => undefined))?.entries ?? []);
      const { input, output, cacheRead, cacheWrite } = stats.tokens;
      return { costUsd: stats.cost, tokens: { input, output, cacheRead, cacheWrite } };
    },
    async abortSession(sessionId) {
      const live = processes.get(sessionId);
      if (live) await live.client.request({ type: "abort" }, { timeoutMs: 0 });
    },
    releaseAfter(sessionId, ms) {
      const deadline = Date.now() + ms;
      // A later run of the same session (persistent mode) sets a later deadline: the older timer ends.
      releaseDeadlines.set(sessionId, deadline);
      const tick = () => {
        if (releaseDeadlines.get(sessionId) !== deadline) return;
        const live = processes.get(sessionId);
        if (!live) {
          releaseDeadlines.delete(sessionId);
          return;
        }
        const remaining = deadline - Date.now();
        if (remaining > 0) {
          // Longer than the idle timeout: keep the process until the deadline.
          processes.lease(sessionId);
          setTimeout(tick, Math.min(remaining, 60_000)).unref();
          return;
        }
        // Someone uses it now: the idle timeout takes over.
        releaseDeadlines.delete(sessionId);
        if (live.busy || live.watchers > 0 || driver.hasUnsettledSubagents(sessionId)) return;
        void processes.close(sessionId).catch(() => undefined);
      };
      tick();
      return Promise.resolve();
    },
    async sessionMessages(sessionId) {
      const path = await fileOf(sessionId);
      return path ? branchMessages(path).catch(() => []) : [];
    },
    createWorktree: (cwd, branch) => addWorktree(cwd, branch),
    async removeWorktree(repoCwd, worktreePath, options) {
      let patch: string | undefined;
      if (options.savePatch) {
        patch = await runGit(worktreePath, ["diff", "HEAD", "--binary"], { filters: true, maxBuffer: PATCH_MAX_BYTES }).catch(() => "");
      }
      try {
        await removeWorktree(repoCwd, worktreePath, options.force);
        return { removed: true, ...(patch ? { patch } : {}) };
      } catch (error) {
        return { removed: false, error: error instanceof Error ? error.message : "The worktree could not be removed", ...(patch ? { patch } : {}) };
      }
    },
  };
  return driver;
}

/**
 * `provider/modelId[:level]` as written, or a bare id pi can use now. A reference to a provider that
 * is not available stands: the node's model check reports it before a session starts.
 */
export function resolveModel(reference: string, available: readonly ModelInfo[]): ModelRef {
  const text = reference.trim();
  const colon = text.lastIndexOf(":");
  const level = colon > 0 ? text.slice(colon + 1) : "";
  const base = THINKING.has(level) ? text.slice(0, colon) : text;
  const thinking = base !== text ? { thinkingLevel: level } : {};
  if (base.includes("/")) {
    const parsed = parseModelReference(base);
    if (!parsed) throw new WorkflowError("model_not_found", `Model "${reference}" was not found`);
    return { ...parsed, ...thinking };
  }
  const found = available.find((model) => model.id === base);
  if (!found) throw new WorkflowError("model_not_found", `Model "${reference}" was not found`);
  return { provider: found.provider, modelId: found.id, ...thinking };
}
