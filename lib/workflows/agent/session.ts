// [agentic-fork] Creates and drives the Pi session of an agent node run (06-pi-agent.md §7).
// The driver is injectable so the node is testable without the SDK; the default one uses
// the same startRpcSession() as the chat, so the session behaves exactly like one there.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { dirname } from "path";
import type { WorkflowRunMetadata } from "./meta";
import { WORKFLOW_RUN_META_TYPE } from "./meta";
import type { ModelRef, PlanProfile, PlanSources } from "./plan";

export interface AgentEventLike {
  type: string;
  [key: string]: unknown;
}

/** The part of AgentSessionWrapper (lib/rpc-manager.ts) the node uses. */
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
  /** undefined = Pi Web's configured tools; [] = Chat only. */
  toolNames?: string[];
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
  openSession?(sessionId: string, sessionFile: string): Promise<AgentSessionLike>;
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

const releaseDeadlines = new Map<string, number>();

/** Writes header and entries the way subagent children are persisted (lib/subagent-runtime.ts). */
export function persistNewSession(sessionManager: {
  getSessionFile(): string | undefined;
  getHeader(): unknown;
  getEntries(): unknown[];
  setSessionFile(file: string): void;
}): string {
  const sessionFile = sessionManager.getSessionFile();
  const header = sessionManager.getHeader();
  if (!sessionFile || !header) throw new Error("The new session has no file");
  mkdirSync(dirname(sessionFile), { recursive: true });
  const lines = [header, ...sessionManager.getEntries()].map((entry) => JSON.stringify(entry));
  writeFileSync(sessionFile, `${lines.join("\n")}\n`, { flag: "wx" });
  sessionManager.setSessionFile(sessionFile);
  return sessionFile;
}

let subagentProbe: ((sessionId: string) => boolean) | undefined;

/** The workflow database of the service that runs the nodes (registered by createWorkflowService). */
interface AgentPersistence {
  db: import("node:sqlite").DatabaseSync;
  executions: import("../db/executions").ExecutionRepository;
  store: { get(id: string): import("../types").WorkflowFile | undefined };
  run(input: import("../engine/manager").StartExecutionInput): ReturnType<import("../engine/manager").ExecutionManager["start"]>;
  stop(executionId: string): boolean;
  /** Prompts per minute per provider for workflow agents (Settings › Workflows). */
  providerRateLimits?(): Record<string, number>;
}

const PERSISTENCE_KEY = Symbol.for("pi-web.workflowAgentPersistence");

export function registerAgentPersistence(persistence: AgentPersistence | undefined): void {
  (globalThis as Record<symbol, AgentPersistence | undefined>)[PERSISTENCE_KEY] = persistence;
}

export function agentPersistence(): AgentPersistence | undefined {
  return (globalThis as Record<symbol, AgentPersistence | undefined>)[PERSISTENCE_KEY];
}

export const defaultAgentSessionDriver: AgentSessionDriver = {
  async checkModel(model) {
    try {
      const [{ getModelRuntimeWithExtensions }, { findDeferredModel }] = await Promise.all([
        import("../../model-runtime"),
        import("../../deferred-provider-models"),
      ]);
      const runtime = await getModelRuntimeWithExtensions();
      // A provider an extension registers only at session_start is known from an earlier session.
      if (!runtime.getProvider(model.provider)) return findDeferredModel(runtime, model.provider, model.modelId) ? undefined : false;
      return Boolean(runtime.getModel(model.provider, model.modelId)) && runtime.hasConfiguredAuth(model.provider);
    } catch {
      return undefined;
    }
  },
  async createSession(input) {
    const [{ SessionManager }, rpc, reader, subagents] = await Promise.all([
      import("@earendil-works/pi-coding-agent"),
      import("../../rpc-manager"),
      import("../../session-reader"),
      import("../../subagent-runtime"),
    ]);
    subagentProbe = subagents.hasUnsettledSubagentRun;
    const sessionManager = SessionManager.create(input.cwd, undefined);
    sessionManager.appendCustomEntry(WORKFLOW_RUN_META_TYPE, input.meta);
    sessionManager.appendSessionInfo(input.title);
    const sessionFile = persistNewSession(sessionManager as never);
    const sessionId = sessionManager.getSessionId();
    reader.cacheSessionPath(sessionId, sessionFile);
    reader.invalidateSessionListCache();
    try {
      const { session } = await rpc.startRpcSession(sessionId, sessionFile, undefined, {
        ...(input.model ? { initialModel: input.model } : {}),
        ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel as never } : {}),
        ...(input.toolNames !== undefined ? { toolNames: input.toolNames } : {}),
      });
      return session as unknown as AgentSessionLike;
    } catch (error) {
      // Nothing ran in it: leave no empty session behind in the sidebar.
      rmSync(sessionFile, { force: true });
      reader.invalidateSessionPathCache(sessionId);
      reader.invalidateSessionListCache();
      throw error;
    }
  },
  hasUnsettledSubagents(sessionId) {
    // Loaded with the first session; before that no subagent can exist.
    return subagentProbe ? subagentProbe(sessionId) : false;
  },
  async loadPlanSources(cwd) {
    const [{ listSubagentProfiles }, { isBuiltInSubagentsEnabled }, { getModelRuntimeWithExtensions }, { parseSubagentModel }] = await Promise.all([
      import("../../subagents"),
      import("../../subagent-settings"),
      import("../../model-runtime"),
      import("../../subagent-runtime"),
    ]);
    const profiles = listSubagentProfiles(cwd).filter((profile) => profile.enabled);
    const runtime = await getModelRuntimeWithExtensions();
    // Code mode `inherit`: what a new chat session in this folder starts with (the project's
    // settings decide in a trusted project, otherwise the global choice).
    const [{ readCodemodePreference, readProjectCodemodeOverride }, { getProjectTrustStatus }, { getAgentDir }] = await Promise.all([
      import("../../codemode-settings"),
      import("../../project-trust"),
      import("@earendil-works/pi-coding-agent"),
    ]);
    let codemodeDefault = false;
    try {
      const project = getProjectTrustStatus(cwd, getAgentDir()).trusted ? readProjectCodemodeOverride(cwd)?.preference : undefined;
      codemodeDefault = (project ?? (await readCodemodePreference())) === "always";
    } catch {
      codemodeDefault = false;
    }
    // The service that runs the node; a plan never starts one of its own.
    const service = agentPersistence();
    return {
      profile: (name) => profiles.find((profile) => profile.name === name) as PlanProfile | undefined,
      resolveModel: (reference): ModelRef => {
        try {
          const parsed = parseSubagentModel(runtime as never, reference);
          if (parsed) {
            const model = parsed.model as { provider: string; id: string };
            return { provider: model.provider, modelId: model.id, ...(parsed.thinkingLevel ? { thinkingLevel: parsed.thinkingLevel } : {}) };
          }
        } catch (error) {
          // A provider an extension registers at session_start is unknown to the shared runtime
          // until a session ran: a `provider/modelId` reference stands, the session start checks it.
          const match = /^([^/\s]+)\/(.+?)(?::(off|minimal|low|medium|high|xhigh|max))?$/.exec(reference.trim());
          if (!match || runtime.getProvider(match[1])) throw error;
          return { provider: match[1], modelId: match[2], ...(match[3] ? { thinkingLevel: match[3] } : {}) };
        }
        throw new Error(`Model "${reference}" was not found`);
      },
      workflowInputSchema: (workflowId) => {
        const workflow = service?.store.get(workflowId);
        const trigger = workflow?.nodes.find((node) => node.type === "pi.executeWorkflowTrigger" && !node.disabled);
        if (!trigger) return undefined;
        const fields = (trigger.parameters.fields as { values?: { name?: string; type?: string }[] } | undefined)?.values ?? [];
        if (trigger.parameters.inputSource !== "fields" || !fields.length) return { type: "object", additionalProperties: true };
        const jsonType = (type: string | undefined) => (type === "number" || type === "boolean" || type === "array" || type === "object" || type === "string" ? type : undefined);
        return {
          type: "object",
          properties: Object.fromEntries(fields.filter((field) => field.name).map((field) => [field.name, jsonType(field.type) ? { type: jsonType(field.type) } : {}])),
        };
      },
      subagentsEnabled: () => isBuiltInSubagentsEnabled(),
      codemodeDefault: () => codemodeDefault,
    };
  },
  async openSession(sessionId, sessionFile) {
    const rpc = await import("../../rpc-manager");
    const { session } = await rpc.startRpcSession(sessionId, sessionFile, undefined);
    return session as unknown as AgentSessionLike;
  },
  async forkTemplate(templateSessionId, input) {
    const [reader, rpc, { randomBytes }] = await Promise.all([import("../../session-reader"), import("../../rpc-manager"), import("crypto")]);
    const sourcePath = await reader.resolveSessionPath(templateSessionId);
    if (!sourcePath) throw new Error(`Template session "${templateSessionId}" was not found`);
    const { forkSessionBranch } = await import("../../session-fork");
    const copy = forkSessionBranch(sourcePath, undefined, input.title);
    // The workflow-run entry goes right after the header, where the list's bounded head read finds
    // it and startRpcSession() reads the resources; the copied entries chain under it.
    const lines = readFileSync(copy.path, "utf8").split("\n").filter(Boolean);
    const header = lines.shift()!;
    const metaId = randomBytes(4).toString("hex");
    const meta = { type: "custom", id: metaId, parentId: null, timestamp: new Date().toISOString(), customType: WORKFLOW_RUN_META_TYPE, data: input.meta };
    const rest = lines.map((line, index) => {
      if (index !== 0) return line;
      const entry = JSON.parse(line) as Record<string, unknown>;
      return JSON.stringify({ ...entry, parentId: metaId });
    });
    writeFileSync(copy.path, `${[header, JSON.stringify(meta), ...rest].join("\n")}\n`);
    reader.cacheSessionPath(copy.sessionId, copy.path);
    reader.invalidateSessionListCache();
    const { session } = await rpc.startRpcSession(copy.sessionId, copy.path, undefined, {
      ...(input.model ? { initialModel: input.model } : {}),
      ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel as never } : {}),
    });
    return session as unknown as AgentSessionLike;
  },
  persistent: {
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
  },
  async releaseAfter(sessionId, ms) {
    const [rpc, { hasUnsettledSubagentRun }] = await Promise.all([import("../../rpc-manager"), import("../../subagent-runtime")]);
    const deadline = Date.now() + ms;
    // A later run of the same session (persistent mode) sets a later deadline: the older timer ends.
    releaseDeadlines.set(sessionId, deadline);
    const tick = () => {
      if (releaseDeadlines.get(sessionId) !== deadline) return;
      const live = rpc.getRpcSession(sessionId);
      if (!live?.isAlive()) {
        releaseDeadlines.delete(sessionId);
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining > 0) {
        // Longer than Pi Web's idle timeout: keep the wrapper until the deadline.
        live.renewIdleTimer();
        setTimeout(tick, Math.min(remaining, 60_000)).unref?.();
        return;
      }
      // Someone uses it now: Pi Web's own idle timeout takes over.
      releaseDeadlines.delete(sessionId);
      if (live.isRunning() || live.getDebugSnapshot().eventListeners > 0 || hasUnsettledSubagentRun(sessionId)) return;
      void live.shutdown().catch(() => undefined);
    };
    tick();
  },
  async abortSession(sessionId) {
    const rpc = await import("../../rpc-manager");
    const live = rpc.getRpcSession(sessionId);
    if (live?.isAlive()) await live.send({ type: "abort" });
  },
  async sessionUsage(sessionId) {
    const [rpc, reader, { computeSessionStats }] = await Promise.all([import("../../rpc-manager"), import("../../session-reader"), import("../../session-stats")]);
    const live = rpc.getRpcSession(sessionId);
    let entries: unknown[];
    if (live?.isAlive()) {
      entries = live.inner.sessionManager.getEntries() as unknown[];
    } else {
      const path = await reader.resolveSessionPath(sessionId);
      if (!path || !existsSync(path)) return null;
      entries = reader.openSessionManager(path).getEntries() as unknown[];
    }
    const stats = computeSessionStats(entries as never);
    return { costUsd: stats.cost, tokens: { input: stats.tokens.input, output: stats.tokens.output, cacheRead: stats.tokens.cacheRead, cacheWrite: stats.tokens.cacheWrite } };
  },
  async sessionMessages(sessionId) {
    const reader = await import("../../session-reader");
    const path = await reader.resolveSessionPath(sessionId);
    if (!path) return [];
    const manager = reader.openSessionManager(path);
    return (manager.getBranch() as unknown as { type: string; message?: unknown }[])
      .filter((entry) => entry.type === "message" && entry.message)
      .map((entry) => entry.message);
  },
  async createWorktree(cwd, branch) {
    const { addWorktree } = await import("../../worktree");
    return addWorktree(cwd, branch);
  },
  async removeWorktree(repoCwd, worktreePath, options) {
    const [{ removeWorktree }, { execFile }] = await Promise.all([import("../../worktree"), import("child_process")]);
    let patch: string | undefined;
    if (options.savePatch) {
      patch = await new Promise<string>((resolve) => {
        execFile("git", ["-C", worktreePath, "diff", "HEAD", "--binary"], { maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => resolve(error ? "" : stdout));
      });
    }
    try {
      await removeWorktree(repoCwd, worktreePath, options.force);
      return { removed: true, ...(patch ? { patch } : {}) };
    } catch (error) {
      return { removed: false, error: error instanceof Error ? error.message : String(error), ...(patch ? { patch } : {}) };
    }
  },
  async recentOutputs(workflowId, nodeName, memoryKey, limit) {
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
  },
};

let driver: AgentSessionDriver = defaultAgentSessionDriver;

export function getAgentSessionDriver(): AgentSessionDriver {
  return driver;
}

/** Tests replace the driver; returns a restore function. */
export function setAgentSessionDriver(next: AgentSessionDriver): () => void {
  const previous = driver;
  driver = next;
  return () => {
    driver = previous;
  };
}
