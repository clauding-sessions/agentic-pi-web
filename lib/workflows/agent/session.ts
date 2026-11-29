// [agentic-fork] Creates and drives the Pi session of an agent node run (06-pi-agent.md §7).
// The driver is injectable so the node is testable without the SDK; the default one uses
// the same startRpcSession() as the chat, so the session behaves exactly like one there.

import { mkdirSync, rmSync, writeFileSync } from "fs";
import { dirname } from "path";
import type { WorkflowRunMetadata } from "./meta";
import { WORKFLOW_RUN_META_TYPE } from "./meta";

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

export interface AgentSessionDriver {
  /** Whether the model exists and its provider has credentials; undefined = cannot tell. */
  checkModel?(model: { provider: string; modelId: string }): Promise<boolean | undefined>;
  createSession(input: CreateAgentSessionInput): Promise<AgentSessionLike>;
  hasUnsettledSubagents(sessionId: string): boolean;
  /** A page has the session open (a human could answer a dialog). */
  isWatched?(sessionId: string): boolean;
}

/** Writes header and entries the way subagent children are persisted (lib/subagent-runtime.ts). */
function persistNewSession(sessionManager: {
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
