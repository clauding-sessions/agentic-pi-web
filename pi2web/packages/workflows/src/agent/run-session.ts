// Opening the session of one agent run (06-pi-agent.md §6, §9): its worktree, the run's
// metadata, and a new, remembered (persistent) or forked session.

import { WorkflowError } from "../errors.ts";
import type { WorkflowRunMetadata } from "./meta.ts";
import type { AgentRunOptions } from "./run-types.ts";
import type { AgentSessionDriver, AgentSessionLike } from "./session.ts";

/** Serialises runs of one persistent session key (06 §6). */
function persistentLock(key: string): Promise<() => void> {
  const scope = globalThis as { __piWebAgentSessionLocks?: Map<string, Promise<void>> };
  const locks = (scope.__piWebAgentSessionLocks ??= new Map());
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const chained = previous.then(() => current);
  locks.set(key, chained);
  return previous.then(() => () => {
    release();
    if (locks.get(key) === chained) locks.delete(key);
  });
}

function workflowSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "workflow";
}

/** The session a run drives, its worktree, and the lock of a persistent session. */
export interface OpenedRunSession {
  session: AgentSessionLike;
  worktree: { path: string; branch: string } | undefined;
  /** A remembered session was reopened. */
  reused: boolean;
  releaseLock: (() => void) | undefined;
}

/** Creates the worktree (isolation) and opens the session; on failure removes the worktree again. */
export async function openRunSession(options: AgentRunOptions, driver: AgentSessionDriver, startedAt: number, hints: string[]): Promise<OpenedRunSession> {
  const { ctx, itemIndex, plan } = options;

  // ---- worktree per run (06 §9)
  let cwd = plan.cwd;
  let worktree: { path: string; branch: string } | undefined;
  if (plan.isolation === "worktree") {
    if (!driver.createWorktree) throw new WorkflowError("worktree_failed", "Worktrees are not available here", { itemIndex });
    const branch = `pi-workflow/${workflowSlug(ctx.workflow.name)}/${ctx.execution.id.slice(0, 8)}-${workflowSlug(ctx.node.name)}${itemIndex ? `-${itemIndex}` : ""}`;
    try {
      worktree = await driver.createWorktree(plan.cwd, branch);
    } catch (error) {
      throw new WorkflowError("worktree_failed", `The worktree could not be created: ${error instanceof Error ? error.message : String(error)}`, { itemIndex });
    }
    cwd = worktree.path;
  }

  const meta: WorkflowRunMetadata = {
    version: 1,
    workflowId: ctx.workflow.id,
    workflowName: ctx.workflow.name,
    executionId: ctx.execution.id,
    nodeId: ctx.node.id,
    nodeName: ctx.node.name,
    runIndex: ctx.runIndex,
    itemIndex,
    ...(plan.profileName ? { agentProfile: plan.profileName } : {}),
    profileHash: plan.profileHash,
    createdAt: new Date(startedAt).toISOString(),
    ...(options.sessionMode === "persistent" ? { memoryKey: options.memoryKey } : {}),
    ...(worktree ? { worktreePath: worktree.path, worktreeBranch: worktree.branch } : {}),
    ...(plan.resourceSnapshot ? { resourceSnapshot: plan.resourceSnapshot } : {}),
    subagentPolicy: plan.subagentPolicy,
    ...(plan.workflowTools.length ? { workflowTools: plan.workflowTools } : {}),
  };
  const createInput = {
    cwd,
    title: `${ctx.workflow.name} · ${ctx.node.name}`,
    meta,
    ...(plan.model ? { model: { provider: plan.model.provider, modelId: plan.model.modelId } } : {}),
    ...(plan.model?.thinkingLevel ? { thinkingLevel: plan.model.thinkingLevel } : {}),
    ...(plan.toolNames !== undefined ? { toolNames: plan.toolNames } : {}),
    // A free agent process is waited for within the node's time limit (T9.3/6).
    wait: { until: startedAt + options.limits.timeoutMs, signal: ctx.signal },
  };

  // ---- the session (06 §6)
  let releaseLock: (() => void) | undefined;
  let session: AgentSessionLike;
  let reused = false;
  try {
    if (options.sessionMode === "persistent") {
      releaseLock = await persistentLock(`${ctx.workflow.id}\0${ctx.node.id}\0${options.memoryKey}`);
      const record = driver.persistent?.get(ctx.workflow.id, ctx.node.id, options.memoryKey);
      const sameConfig = record && (options.keepSessionOnConfigChange || record.profileHash === plan.profileHash);
      if (record && sameConfig && driver.openSession) {
        try {
          session = await driver.openSession(record.sessionId, record.sessionPath, createInput.wait);
          reused = true;
        } catch (error) {
          // No free agent process in time: a new session would not get one either.
          if (error instanceof WorkflowError && error.code === "agent_timeout") throw error;
          hints.push("The remembered session could not be reopened; a new one started");
          session = await driver.createSession(createInput);
        }
      } else {
        if (record && !sameConfig) hints.push(`The configuration changed; a new session replaces ${record.sessionId}`);
        session = await driver.createSession(createInput);
      }
      driver.persistent?.set(ctx.workflow.id, ctx.node.id, options.memoryKey, { sessionId: session.sessionId, sessionPath: session.sessionFile, profileHash: plan.profileHash });
    } else if (options.sessionMode === "forkTemplate") {
      if (!options.templateSessionId) throw new WorkflowError("invalid_parameter", "Choose the template session", { itemIndex });
      if (!driver.forkTemplate) throw new WorkflowError("invalid_parameter", "Template sessions are not available here", { itemIndex });
      session = await driver.forkTemplate(options.templateSessionId, createInput);
    } else {
      session = await driver.createSession(createInput);
    }
  } catch (error) {
    releaseLock?.();
    if (worktree) await driver.removeWorktree?.(plan.cwd, worktree.path, { force: true, savePatch: false }).catch(() => undefined);
    if (error instanceof WorkflowError) throw error;
    throw new WorkflowError("session_start_failed", `The agent session could not start: ${error instanceof Error ? error.message : String(error)}`, { cause: error, itemIndex });
  }
  return { session, worktree, reused, releaseLock };
}
