// A session's chat: its pi started (or resumed from its file), commands sent
// through the session's adapter, its live state, and the stream every page
// of the session shares. The routes (controllers/agent-routes.ts) only read
// requests and write answers.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { TO_BRIDGE } from "@pi2web/bridge";
import { RpcCommandError, type RpcCommand, type UiResponse } from "@pi2web/pi-rpc";
import { ProcessError, ServiceError, type DebugRunExtras, type ServerContext, type SessionProcess } from "@pi2web/server";
import { findSessionFile, readSessionFile, sessionTotalActiveMs, sessionsDir } from "@pi2web/session-files";
import { CWD_MISSING_REASON, cwdMissingBody } from "@pi2web/shared/missing-cwd";
import type { SandboxChoice } from "@pi2web/shared/sandbox-project";
import { z } from "zod";
import {
  UNBOUNDED_COMMANDS,
  type CloneCommandSchema,
  type CommandSchema,
  type ForkCommandSchema,
  type GetSandboxSchema,
  type GetToolsSchema,
  type NavigateTreeSchema,
  type SetSandboxSchema,
  type SetToolsSchema,
} from "../models/schemas.ts";
import { HEARTBEAT_MS } from "./events.ts";
import { copySessionById } from "./fork.ts";
import { validateAgentImages } from "./images.ts";
import { trackLiveNotices } from "./live-notices.ts";
import { getSandbox, setSandbox } from "./sandbox.ts";
import { SessionAdapter, type AdapterSink } from "./session-adapter.ts";
import { expandSessionReferences, resolveSessionReferenceForSend } from "./session-reference.ts";
import { nameSideChat } from "./side-name.ts";
import { getTools, pinTools, setTools } from "./tools.ts";
import { isBridgeCommand, navigateTree, withoutBridgeCommand } from "./tree.ts";

/** Larger session files are named as unreadable in a # quote instead of parsed whole. */
export const MAX_QUOTED_SESSION_BYTES = 64 * 1024 * 1024;
/** How long a command may take; commands that wait for model work have no limit. */
const COMMAND_TIMEOUT_MS = 30_000;
const SystemPromptSchema = z.object({ systemPrompt: z.string() });

export interface ModelChoice {
  provider?: string | undefined;
  modelId?: string | undefined;
  thinkingLevel?: string | undefined;
}

export interface NewSessionRequest extends ModelChoice {
  cwd: string;
  /** `ensure_session` starts the session only; anything else is a command sent once it runs. */
  type: string;
  toolNames?: string[] | undefined;
  /** Left out: the project's choice (Settings › Sandbox); `{ enabled: false }` is the user's own. */
  sandbox?: SandboxChoice | undefined;
  /** The rest of the first command's fields. */
  command: Record<string, unknown>;
}

/** A command of the composer: pi's own, or one the server answers (tools, sandbox, fork, …). */
export type SessionCommand =
  | z.infer<typeof CommandSchema>
  | z.infer<typeof ForkCommandSchema>
  | z.infer<typeof CloneCommandSchema>
  | z.infer<typeof NavigateTreeSchema>
  | z.infer<typeof GetToolsSchema>
  | z.infer<typeof SetToolsSchema>
  | z.infer<typeof GetSandboxSchema>
  | z.infer<typeof SetSandboxSchema>;

export interface ChatServiceOptions {
  /** The project's sandbox choice for a new session in `cwd` that names none. */
  sandboxDefault?: ((cwd: string) => Promise<SandboxChoice>) | undefined;
}

export class ChatService {
  readonly #ctx: ServerContext;
  readonly #sandboxDefault: ChatServiceOptions["sandboxDefault"];
  readonly #adapters = new WeakMap<SessionProcess, SessionAdapter>();

  constructor(ctx: ServerContext, options: ChatServiceOptions = {}) {
    this.#ctx = ctx;
    this.#sandboxDefault = options.sandboxDefault;
  }

  /** Gives every session process its adapter, and the Debug panel its view of the runs. */
  watchProcesses(): void {
    const { processes, debug } = this.#ctx;
    processes.onStart((proc) => {
      if (proc.sessionId !== "control") trackLiveNotices(proc, this.#ctx);
      this.#adapters.set(proc, new SessionAdapter(proc, processes, { expandReferences: (text) => this.#expandReferences(text) }));
    });
    processes.onExit((proc, reason) => this.#adapters.get(proc)?.end(reason));
    processes.onUiDismissed((proc, id) => void this.#adapters.get(proc)?.respondUi(id));
    debug.add({ heartbeatMs: HEARTBEAT_MS, run: (proc) => debugRun(this.#adapters.get(proc)) });
  }

  /** A new session in `cwd`, with the new-session bar's model, tools and sandbox, and its first command. */
  async start(request: NewSessionRequest) {
    const { cwd, type, toolNames } = request;
    // A remote PC's folder is checked there; its sandbox and tools are set there, the preset at the start.
    const remote = this.#ctx.remote?.ownsPath(cwd) === true;
    if (!remote && (!isAbsolute(cwd) || !(await isDirectory(cwd)))) {
      throw new ServiceError("invalid", "Folder not found", { cwdMissing: true, ...promptRejected(type) });
    }
    const proc = await this.#ctx.processes
      .open(remote ? { cwd, ...(toolNames ? { toolNames } : {}) } : { cwd, chatOnly: toolNames?.length === 0 })
      .catch((error: unknown) => rejectPrompt(error, type));
    const sandbox = remote ? undefined : (request.sandbox ?? (await this.#sandboxDefault?.(cwd)));
    if (sandbox?.enabled) {
      await setSandbox(proc, sandbox).catch(async (error: unknown) => {
        await this.#ctx.processes.close(proc.sessionId);
        throw error;
      });
    }
    await applyModelChoice(proc, request, type);
    if (!remote && toolNames !== undefined) await pinTools(proc, toolNames);
    const summary = await stateSummary(proc);
    const data = type === "ensure_session" ? null : await this.#forward(this.#adapterOf(proc), { ...request.command, type } as RpcCommand);
    return { sessionId: proc.sessionId, data, ...summary };
  }

  /** A page's answer to an extension's dialog; the session must be running. */
  async respondUi(sessionId: string, requestId: string, response: UiResponse): Promise<void> {
    const proc = this.#ctx.processes.get(sessionId);
    if (!proc) throw new ServiceError("not_found", "Session not found");
    await this.#adapterOf(proc).respondUi(requestId, response);
  }

  /** Runs one composer command on the session, starting its pi when it is not running. */
  async command(sessionId: string, command: SessionCommand): Promise<unknown> {
    if (command.type === "fork" || command.type === "clone") return copySessionById(this.#ctx, sessionId, command, (proc) => this.#adapters.get(proc));
    const proc = await this.#process(sessionId, command.type).catch((error: unknown) => rejectPrompt(error, command.type));
    if (proc.remote) {
      const answer = remoteOnly(proc, command.type);
      if (answer !== undefined) return answer;
    }
    switch (command.type) {
      case "navigate_tree":
        return navigateTree(this.#adapterOf(proc), command.targetId, command.summarize);
      case "reload":
        await this.#reload(proc);
        return null;
      case "get_state":
        return this.#liveState(proc);
      case "get_tools":
        return getTools(proc);
      case "set_tools":
        return setTools(this.#ctx.processes, proc, command.toolNames, isFile);
      case "get_sandbox":
        return getSandbox(proc);
      case "set_sandbox":
        return setSandbox(proc, { enabled: command.enabled, network: command.network });
      default: {
        const data = await this.#forward(this.#adapterOf(proc), command as RpcCommand);
        if (command.type === "prompt") void nameSideChat(proc, command.message).catch(() => undefined);
        return data;
      }
    }
  }

  /** The running session's live state, or undefined when pi is not running it. */
  async runningState(sessionId: string, withSystemPrompt = true): Promise<Record<string, unknown> | undefined> {
    const proc = this.#ctx.processes.get(sessionId);
    return proc ? this.#liveState(proc, withSystemPrompt) : undefined;
  }

  /** Whether the session exists: running, on a remote PC, or as a file. */
  async exists(sessionId: string): Promise<boolean> {
    if (this.#ctx.processes.get(sessionId) || this.#ctx.remote?.ownsSession(sessionId)) return true;
    return (await findSessionFile(await sessionsDir(this.#ctx.config), sessionId)) !== undefined;
  }

  /** Resets the session's idle timer; answers whether it is at work or waits for the user. */
  lease(sessionId: string) {
    const { processes } = this.#ctx;
    const alive = processes.lease(sessionId);
    const proc = processes.get(sessionId);
    return {
      running: alive && Boolean(proc?.running || proc?.compacting),
      awaitingInput: alive && (proc?.dialogs.size ?? 0) > 0,
      subagentsActive: this.#subagentsActive(sessionId),
    };
  }

  /**
   * Opens a page's stream of the session, starting its pi when it is not
   * running: that is how a page resumes a session stopped while idle. A
   * session whose folder is gone streams as readable, never running.
   */
  async openStream(sessionId: string): Promise<{ kind: "live"; connect: (sink: AdapterSink) => () => void } | { kind: "cwd-missing" } | { kind: "failed"; message: string }> {
    let proc: SessionProcess;
    try {
      proc = await this.#process(sessionId);
    } catch (error) {
      if (error instanceof ServiceError && error.details.reason === CWD_MISSING_REASON) return { kind: "cwd-missing" };
      if (error instanceof ProcessError) return { kind: "failed", message: error.message };
      throw error;
    }
    return { kind: "live", connect: (sink) => this.#connect(proc, sink) };
  }

  #connect(proc: SessionProcess, sink: AdapterSink): () => void {
    // The end of a run while a subagent of the session still works is no end of the task: no chime yet (Pi Web's withSubagentsActive).
    const mark = (event: { type: string }) =>
      (event.type === "prompt_done" || event.type === "agent_settled") && this.#subagentsActive(proc.sessionId) ? { ...event, subagentsActive: true } : event;
    const leave = this.#adapterOf(proc).connect({ send: (event) => sink.send(mark(event)), close: () => sink.close() });
    // A workflow run lets a page that shows the session answer a dialog first.
    proc.watchers++;
    return () => {
      proc.watchers--;
      leave();
    };
  }

  #subagentsActive(sessionId: string): boolean {
    return this.#ctx.processes.activeSubagents().some((run) => run.parentSessionId === sessionId);
  }

  #adapterOf(proc: SessionProcess): SessionAdapter {
    const adapter = this.#adapters.get(proc);
    if (!adapter) throw new ServiceError("unavailable", "Session is not ready");
    return adapter;
  }

  /**
   * The session's process, started from its file when pi is not running it.
   * pi will not open a session whose folder is gone (it offers a fork into
   * another folder): that is answered with the folder, so the composer offers
   * the same (POST /api/sessions/:id/fork { cwd }).
   */
  async #process(sessionId: string, type = ""): Promise<SessionProcess> {
    const { processes, remote, config } = this.#ctx;
    const live = processes.get(sessionId);
    if (live) return live;
    // A remote PC's session (T12.4): its PC starts, resumes or still runs it; never a local file.
    if (remote?.ownsSession(sessionId)) return processes.open({ sessionId, cwd: "" });
    const file = await findSessionFile(await sessionsDir(config), sessionId);
    if (!file) throw new ServiceError("not_found", "Session not found");
    if (!file.cwd || !(await isDirectory(file.cwd))) {
      const { error, ...details } = cwdMissingBody(file.cwd);
      throw new ServiceError("invalid", error, { ...details, ...promptRejected(type) });
    }
    return processes.open({ sessionFile: file.path, cwd: file.cwd, sessionId });
  }

  /**
   * RPC has no reload: a new pi on the same session file loads extensions,
   * skills, prompts and settings afresh. The pages' streams close and reconnect.
   */
  async #reload(proc: SessionProcess): Promise<void> {
    if (proc.running || proc.compacting) throw new ServiceError("conflict", "Wait for the current response to finish before reloading.");
    const sessionFile = proc.sessionFile && (await isFile(proc.sessionFile)) ? proc.sessionFile : undefined;
    await this.#ctx.processes.close(proc.sessionId);
    await this.#ctx.processes.open(sessionFile ? { sessionFile, cwd: proc.cwd, sessionId: proc.sessionId } : { cwd: proc.cwd, sessionId: proc.sessionId });
  }

  /** pi's state plus what Pi Web's state also carried: context use, active time, queue, extension statuses and widgets. */
  async #liveState(proc: SessionProcess, withSystemPrompt = true): Promise<Record<string, unknown>> {
    const [state, stats, systemPrompt] = await Promise.all([
      proc.client.request({ type: "get_state" }) as Promise<Record<string, unknown>>,
      proc.client.request({ type: "get_session_stats" }).catch(() => null) as Promise<{ contextUsage?: unknown } | null>,
      withSystemPrompt ? systemPromptOf(proc) : undefined,
    ]);
    const adapter = this.#adapterOf(proc);
    const file = typeof state.sessionFile === "string" ? state.sessionFile : proc.sessionFile;
    return {
      ...state,
      contextUsage: stats?.contextUsage ?? null,
      totalActiveMs: (await sessionTotalActiveMs(file)) ?? 0,
      ...adapter.liveState(),
      ...adapter.display.state(),
      ...(systemPrompt === undefined ? {} : { systemPrompt }),
    };
  }

  async #forward(adapter: SessionAdapter, command: RpcCommand): Promise<unknown> {
    if (command.type === "prompt" || command.type === "steer" || command.type === "follow_up") {
      const imageError = validateAgentImages(command.images);
      if (imageError) throw new ServiceError("invalid", imageError, promptRejected(command.type));
      if (isBridgeCommand(command.message)) throw new ServiceError("invalid", "This command is Pi2Web's own.");
    }
    try {
      const data = await adapter.send(command, UNBOUNDED_COMMANDS.has(command.type) ? 0 : COMMAND_TIMEOUT_MS);
      return command.type === "get_commands" ? withoutBridgeCommand(data) : data;
    } catch (error) {
      // pi's own refusal ("Model not found") is meant for the user; anything else is internal.
      if (error instanceof RpcCommandError) throw new ServiceError("invalid", error.message, promptRejected(command.type));
      throw error;
    }
  }

  /** The composer's # session references, quoted from their files at send time. */
  async #expandReferences(text: string): Promise<string> {
    if (!text.includes("#session:")) return text;
    const dir = await sessionsDir(this.#ctx.config);
    const deps = {
      resolveSessionPath: async (id: string) => (await findSessionFile(dir, id))?.path ?? null,
      // A quote takes at most 60k characters; a file far larger is not read into memory for it.
      readSession: async (path: string) => {
        if ((await stat(path)).size > MAX_QUOTED_SESSION_BYTES) throw new Error("too large to quote");
        return readSessionFile(path);
      },
      modifiedAt: async (path: string) => (await stat(path)).mtime.toISOString(),
    };
    return expandSessionReferences(text, (id, maxChars) => resolveSessionReferenceForSend(id, deps, maxChars));
  }
}

/** pi's current system prompt, which RPC does not report: from the bridge, or absent without one. */
function systemPromptOf(proc: SessionProcess): Promise<string | undefined> {
  if (!proc.bridge?.connected) return Promise.resolve(undefined);
  return proc.bridge.request(TO_BRIDGE.systemPrompt, undefined, SystemPromptSchema, 3_000).then(
    (answer) => answer.systemPrompt,
    () => undefined,
  );
}

/**
 * What a remote session answers here instead of its bridge (T12.4): its PC
 * sets the sandbox and the tools (at the start); fork, clone and moving to
 * another branch would make a session on this side. Undefined: as local.
 */
function remoteOnly(proc: SessionProcess, type: string): unknown {
  const rights = proc.remote?.rights;
  // A sandbox the PC requires lets the network through unless a session chose otherwise (packages/bridge SessionSandbox).
  if (type === "get_sandbox") return { enabled: rights?.sandbox ?? true, network: true, state: rights?.sandbox === false ? "off" : "on", reason: "Set on the remote PC." };
  if (type === "set_sandbox" || type === "get_tools" || type === "set_tools") throw new ServiceError("conflict", "This is set on the remote PC.");
  if (type === "fork" || type === "clone" || type === "navigate_tree") throw new ServiceError("conflict", "Not available for a remote session.");
  return undefined;
}

/** Counts and flags only, never a message. A copy under way reads as a fork (a clone is one too). */
function debugRun(adapter: SessionAdapter | undefined): DebugRunExtras | undefined {
  if (!adapter) return undefined;
  const live = adapter.liveState();
  return {
    promptRunning: live.isPromptRunning,
    bashRunning: live.isBashRunning,
    queuedMessages: live.queuedMessages.steering.length + live.queuedMessages.followUp.length,
    runningTools: adapter.runningTools.size,
    replacement: adapter.copying ?? null,
  };
}

/** A prompt that never reached pi: the answer says so, and the UI keeps the draft. */
function rejectPrompt(error: unknown, type: string): never {
  if (type !== "prompt") throw error;
  // A refusal with its own details (a missing folder) says so already.
  if (error instanceof ServiceError) {
    if (Object.keys(error.details).length > 0) throw error;
    throw new ServiceError(error.kind, error.message, promptRejected(type));
  }
  if (error instanceof ProcessError) throw new ServiceError(PROCESS_ERROR_KINDS[error.status], error.message, promptRejected(type));
  throw error;
}

const PROCESS_ERROR_KINDS = { 400: "invalid", 409: "conflict", 500: "failed", 503: "unavailable" } as const;

/** The model and reasoning level the new-session bar chose; pi's own refusal reaches the user. */
async function applyModelChoice(proc: SessionProcess, choice: ModelChoice, type: string): Promise<void> {
  try {
    if (choice.provider && choice.modelId) await proc.client.request({ type: "set_model", provider: choice.provider, modelId: choice.modelId });
    if (choice.thinkingLevel) await proc.client.request({ type: "set_thinking_level", level: choice.thinkingLevel });
  } catch (error) {
    if (!(error instanceof RpcCommandError)) throw error;
    throw new ServiceError("invalid", error.message, promptRejected(type));
  }
}

async function stateSummary(proc: SessionProcess) {
  const state = (await proc.client.request({ type: "get_state" })) as { model?: { id: string; provider: string }; thinkingLevel?: string };
  return {
    model: state.model ? { provider: state.model.provider, modelId: state.model.id } : null,
    thinkingLevel: state.thinkingLevel,
  };
}

/** The UI keeps the draft when a prompt was not accepted. */
function promptRejected(type: string): Record<string, unknown> {
  return type === "prompt" ? { code: "prompt_rejected", accepted: false } : {};
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
