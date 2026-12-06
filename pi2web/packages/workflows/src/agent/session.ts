// The Pi session of an agent node run (06-pi-agent.md §7), as an interface: the engine knows
// nothing of pi. The server installs a driver that starts `pi --mode rpc` (T9.3); until then,
// and in tests without one, an agent node fails with `agent_unavailable`.

import type { DatabaseSync } from "node:sqlite";
import type { ExecutionRepository } from "../db/executions.ts";
import type { ExecutionManager } from "../engine/manager.ts";
import type { StartExecutionInput } from "../engine/execution-types.ts";
import { WorkflowError } from "../errors.ts";
import type { WorkflowFile } from "../types.ts";
import type { WorkflowRunMetadata } from "./meta.ts";
import type { PlanSources } from "./plan.ts";

export interface AgentEventLike {
  type: string;
  [key: string]: unknown;
}

/** The part of a running pi session the node uses. */
export interface AgentSessionLike {
  readonly sessionId: string;
  readonly sessionFile: string;
  send(command: Record<string, unknown>): Promise<unknown>;
  onEvent(listener: (event: AgentEventLike) => void): () => void;
  isRunning(): boolean;
  isAlive(): boolean;
}

export interface CreateAgentSessionInput {
  cwd: string;
  title: string;
  meta: WorkflowRunMetadata;
  model?: { provider: string; modelId: string };
  thinkingLevel?: string;
  /** undefined = the configured tools; [] = Chat only. */
  toolNames?: string[];
  /** How long the start may wait for a free workflow agent process (T9.3/6). */
  wait?: AgentStartWait;
}

/** Until when (epoch ms) a start may wait for a free workflow agent process, and what cancels the wait. */
export interface AgentStartWait {
  until: number;
  signal?: AbortSignal;
}

export interface PersistentSessionRecord {
  sessionId: string;
  sessionPath: string;
  profileHash?: string;
}

export interface SessionUsage {
  costUsd: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface AgentSessionDriver {
  /** Whether the model exists and its provider has credentials; undefined = cannot tell. */
  checkModel?(model: { provider: string; modelId: string }): Promise<boolean | undefined>;
  createSession(input: CreateAgentSessionInput): Promise<AgentSessionLike>;
  hasUnsettledSubagents(sessionId: string): boolean;
  /** A page has the session open (a human could answer a dialog). */
  isWatched?(sessionId: string): boolean;
  /** Profiles, models and target schemas for resolveAgentPlan (06 §4). */
  loadPlanSources?(cwd: string): Promise<PlanSources>;
  /** Reopens an existing session (persistent mode). */
  openSession?(sessionId: string, sessionFile: string, wait?: AgentStartWait): Promise<AgentSessionLike>;
  /** Copies a template session's branch, with the workflow-run entry right after its header. */
  forkTemplate?(templateSessionId: string, input: CreateAgentSessionInput): Promise<AgentSessionLike>;
  persistent?: {
    get(workflowId: string, nodeId: string, memoryKey: string): PersistentSessionRecord | undefined;
    set(workflowId: string, nodeId: string, memoryKey: string, record: PersistentSessionRecord): void;
  };
  /** Usage of a session file (a subagent child's, collected for the node's cost). */
  sessionUsage?(sessionId: string): Promise<SessionUsage | null>;
  /** Stops a running session's turn (a subagent child when the node's budget is exceeded). */
  abortSession?(sessionId: string): Promise<void>;
  /**
   * Closes the session's wrapper `ms` after the run (keepSessionAliveMs), unless it runs again,
   * a page streams it or a subagent of it is unsettled; the file stays.
   */
  releaseAfter?(sessionId: string, ms: number): Promise<void>;
  /** The messages of a session (output.includeTranscript). */
  sessionMessages?(sessionId: string): Promise<unknown[]>;
  createWorktree?(cwd: string, branch: string): Promise<{ path: string; branch: string }>;
  /** Removes the worktree; returns its uncommitted changes as a patch first when `savePatch`. */
  removeWorktree?(repoCwd: string, worktreePath: string, options: { force: boolean; savePatch: boolean }): Promise<{ removed: boolean; patch?: string; error?: string }>;
  /** Answers (`text`) of earlier successful runs of this node with this memory key, newest last. */
  recentOutputs?(workflowId: string, nodeName: string, memoryKey: string, limit: number): Promise<string[]>;
}

/** The workflow database of the service that runs the nodes (registered by createWorkflowService). */
interface AgentPersistence {
  db: DatabaseSync;
  executions: ExecutionRepository;
  store: { get(id: string): WorkflowFile | undefined };
  run(input: StartExecutionInput): ReturnType<ExecutionManager["start"]>;
  stop(executionId: string): boolean;
  /** Prompts per minute per provider for workflow agents (Settings › Workflows). */
  providerRateLimits?(): Record<string, number>;
}

const PERSISTENCE_KEY = Symbol.for("pi2web.workflowAgentPersistence");

export function registerAgentPersistence(persistence: AgentPersistence | undefined): void {
  (globalThis as Record<symbol, AgentPersistence | undefined>)[PERSISTENCE_KEY] = persistence;
}

export function agentPersistence(): AgentPersistence | undefined {
  return (globalThis as Record<symbol, AgentPersistence | undefined>)[PERSISTENCE_KEY];
}

/** Persistent sessions and window memory live in the workflow database, not in pi. */
const persistent: NonNullable<AgentSessionDriver["persistent"]> = {
  get(workflowId, nodeId, memoryKey) {
    const row = agentPersistence()?.db.prepare(`SELECT session_id, session_path, profile_hash FROM persistent_agent_sessions WHERE workflow_id = ? AND node_id = ? AND memory_key = ?`)
      .get(workflowId, nodeId, memoryKey) as { session_id: string; session_path: string; profile_hash: string | null } | undefined;
    if (!row) return undefined;
    return { sessionId: row.session_id, sessionPath: row.session_path, ...(row.profile_hash ? { profileHash: row.profile_hash } : {}) };
  },
  set(workflowId, nodeId, memoryKey, record) {
    agentPersistence()?.db.prepare(`INSERT INTO persistent_agent_sessions (workflow_id, node_id, memory_key, session_id, session_path, updated_at, profile_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workflow_id, node_id, memory_key) DO UPDATE SET session_id = excluded.session_id,
      session_path = excluded.session_path, updated_at = excluded.updated_at, profile_hash = excluded.profile_hash`)
      .run(workflowId, nodeId, memoryKey, record.sessionId, record.sessionPath, new Date().toISOString(), record.profileHash ?? null);
  },
};

async function recentOutputs(workflowId: string, nodeName: string, memoryKey: string, limit: number): Promise<string[]> {
  const persistence = agentPersistence();
  if (!persistence) return [];
  const texts: string[] = [];
  for (const execution of persistence.executions.list({ workflowId, status: ["success"], limit: 50 }).items) {
    const runs = persistence.executions.getData(execution.id)?.runData[nodeName] ?? [];
    for (const run of runs) {
      for (const item of run.data?.main?.[0] ?? []) {
        if (item.json.memoryKey === memoryKey && typeof item.json.text === "string") texts.push(item.json.text);
      }
    }
    if (texts.length >= limit) break;
  }
  return texts.slice(0, limit).reverse();
}

/** The parts of a driver that need no pi; a server's driver spreads it and adds the sessions. */
export const databaseAgentSessionDriver: Pick<AgentSessionDriver, "persistent" | "recentOutputs"> = { persistent, recentOutputs };

const unavailableDriver: AgentSessionDriver = {
  ...databaseAgentSessionDriver,
  createSession() {
    return Promise.reject(new WorkflowError("agent_unavailable", "Agent nodes are not available on this server"));
  },
  hasUnsettledSubagents: () => false,
};

let driver: AgentSessionDriver = unavailableDriver;

export function getAgentSessionDriver(): AgentSessionDriver {
  return driver;
}

/** The server (and tests) install the driver; returns a restore function. */
export function setAgentSessionDriver(next: AgentSessionDriver): () => void {
  const previous = driver;
  driver = next;
  return () => {
    driver = previous;
  };
}
