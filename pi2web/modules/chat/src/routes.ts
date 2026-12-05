// /api/agent/* and /api/sessions/:id/state: start a session's pi, send it
// commands, stream its events through the session's adapter. Paths and JSON
// shapes follow the API contract (docs/api-contract.md), so the copied UI
// talks to these routes unchanged.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { TO_BRIDGE } from "@pi2web/bridge";
import { RpcCommandError, type RpcCommand } from "@pi2web/pi-rpc";
import { ProcessError, fail, readJson, readQuery, sse, type App, type DebugRunExtras, type ServerContext, type SessionProcess } from "@pi2web/server";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { cwdMissingBody } from "@pi2web/shared/missing-cwd";
import { HEARTBEAT_MS, isDroppableEvent } from "./events.ts";
import { CloneCommandSchema, copySession, ForkCommandSchema } from "./fork.ts";
import { validateAgentImages } from "./images.ts";
import { CommandSchema, NewSessionSchema, SessionIdSchema, UNBOUNDED_COMMANDS, UiResponseSchema } from "./schemas.ts";
import { trackLiveNotices } from "./live-notices.ts";
import { SessionAdapter } from "./session-adapter.ts";
import { isBridgeCommand, NavigateTreeSchema, navigateTree, withoutBridgeCommand } from "./tree.ts";
import { nameSideChat } from "./side-name.ts";
import { GetToolsSchema, getTools, pinTools, SetToolsSchema, setTools } from "./tools.ts";
import { GetSandboxSchema, getSandbox, SetSandboxSchema, setSandbox } from "./sandbox.ts";
import { findSessionFile, readSessionFile, sessionTotalActiveMs, sessionsDir } from "@pi2web/session-files";
import { expandSessionReferences, resolveSessionReferenceForSend } from "./session-reference.ts";

/** Larger session files are named as unreadable in a # quote instead of parsed whole. */
export const MAX_QUOTED_SESSION_BYTES = 64 * 1024 * 1024;
const SystemPromptSchema = z.object({ systemPrompt: z.string() });

/** pi's current system prompt, which RPC does not report: from the bridge, or absent without one. */
function systemPromptOf(proc: SessionProcess): Promise<string | undefined> {
  if (!proc.bridge?.connected) return Promise.resolve(undefined);
  return proc.bridge.request(TO_BRIDGE.systemPrompt, undefined, SystemPromptSchema, 3_000).then(
    (answer) => answer.systemPrompt,
    () => undefined,
  );
}

export function chatRoutes(app: App, ctx: ServerContext): void {
  /** The composer's # session references, quoted from their files at send time. */
  const expandReferences = async (text: string): Promise<string> => {
    if (!text.includes("#session:")) return text;
    const dir = await sessionsDir(ctx.config);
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
  };
  const adapters = new WeakMap<SessionProcess, SessionAdapter>();
  ctx.processes.onStart((proc) => {
    if (proc.sessionId !== "control") trackLiveNotices(proc, ctx);
    adapters.set(proc, new SessionAdapter(proc, ctx.processes, { expandReferences }));
  });
  ctx.processes.onExit((proc, reason) => {
    adapters.get(proc)?.end(reason);
  });
  ctx.processes.onUiDismissed((proc, id) => void adapters.get(proc)?.respondUi(id));
  // The Debug panel's view of a run beyond the process manager's flags.
  ctx.debug.add({ heartbeatMs: HEARTBEAT_MS, run: (proc) => debugRun(adapters.get(proc)) });
  const adapterOf = (proc: SessionProcess) => {
    const adapter = adapters.get(proc);
    if (!adapter) fail(503, "Session is not ready");
    return adapter;
  };

  /**
   * The session's process, started from its file when pi is not running it.
   * pi will not open a session whose folder is gone (it offers a fork into
   * another folder): that is answered with the folder, so the composer offers
   * the same (POST /api/sessions/:id/fork { cwd }).
   */
  const sessionProcess = async (id: string, type = ""): Promise<SessionProcess> => {
    const live = ctx.processes.get(id);
    if (live) return live;
    // A remote PC's session (T12.4): its PC starts, resumes or still runs it; never a local file.
    if (ctx.remote?.ownsSession(id)) return ctx.processes.open({ sessionId: id, cwd: "" });
    const file = await findSessionFile(await sessionsDir(ctx.config), id);
    if (!file) fail(404, "Session not found");
    if (!file.cwd || !(await isDirectory(file.cwd))) {
      throw new HTTPException(400, { res: Response.json({ ...cwdMissingBody(file.cwd), ...promptRejected(type) }, { status: 400 }) });
    }
    return ctx.processes.open({ sessionFile: file.path, cwd: file.cwd, sessionId: id });
  };

  app.post("/api/agent/new", async (c) => {
    const body = await readJson(c, NewSessionSchema);
    const { cwd, type, provider, modelId, thinkingLevel, toolNames, sandbox, ...rest } = body;
    // A remote PC's folder is checked there; its sandbox and tools are set there, the preset at the start.
    const remote = ctx.remote?.ownsPath(cwd) === true;
    if (!remote && (!isAbsolute(cwd) || !(await isDirectory(cwd)))) {
      return c.json({ error: "Folder not found", cwdMissing: true, ...promptRejected(type) }, 400);
    }
    const proc = await ctx.processes
      .open(remote ? { cwd, ...(toolNames ? { toolNames } : {}) } : { cwd, chatOnly: toolNames?.length === 0 })
      .catch((error: unknown) => rejectPrompt(error, type));
    if (!remote && sandbox?.enabled) await setSandbox(proc, sandbox).catch(async (error: unknown) => {
      await ctx.processes.close(proc.sessionId);
      throw error;
    });
    await applyModelChoice(proc, { provider, modelId, thinkingLevel }, type);
    if (!remote && toolNames !== undefined) await pinTools(proc, toolNames);
    const state = await stateSummary(proc);
    if (type === "ensure_session") return c.json({ success: true, sessionId: proc.sessionId, data: null, ...state });
    const data = await forward(adapterOf(proc), { ...rest, type });
    return c.json({ success: true, sessionId: proc.sessionId, data, ...state });
  });

  app.post("/api/agent/:id", async (c) => {
    const id = parseId(c.req.param("id"));
    const body = await readJson(c, z.union([UiResponseSchema, ForkCommandSchema, CloneCommandSchema, NavigateTreeSchema, GetToolsSchema, SetToolsSchema, GetSandboxSchema, SetSandboxSchema, CommandSchema]));
    if (body.type === "extension_ui_response") {
      const proc = ctx.processes.get(id);
      if (!proc) fail(404, "Session not found");
      const { type: _type, id: requestId, ...response } = body;
      await adapterOf(proc).respondUi(requestId, response);
      return c.json({ success: true, data: null });
    }
    // Extension argument completions need the bridge (T7.1); until then there are none.
    if (body.type === "get_argument_completions") return c.json({ success: true, data: null });
    const proc = await sessionProcess(id, body.type).catch((error: unknown) => rejectPrompt(error, body.type));
    if (proc.remote) {
      const answer = remoteOnly(proc, body.type);
      if (answer !== undefined) return c.json({ success: true, data: answer });
    }
    if (body.type === "fork" || body.type === "clone") {
      return c.json({ success: true, data: await copySession(adapterOf(proc), ctx.processes, body) });
    }
    if (body.type === "navigate_tree") return c.json({ success: true, data: await navigateTree(adapterOf(proc), body.targetId) });
    if (body.type === "reload") {
      await reload(proc);
      return c.json({ success: true, data: null });
    }
    if (body.type === "get_state") return c.json({ success: true, data: await liveState(proc) });
    if (body.type === "get_tools") return c.json({ success: true, data: await getTools(proc) });
    if (body.type === "set_tools") return c.json({ success: true, data: await setTools(ctx.processes, proc, body.toolNames, isFile) });
    if (body.type === "get_sandbox") return c.json({ success: true, data: await getSandbox(proc) });
    if (body.type === "set_sandbox") return c.json({ success: true, data: await setSandbox(proc, { enabled: body.enabled, network: body.network }) });
    const data = await forward(adapterOf(proc), body);
    if (body.type === "prompt") void nameSideChat(proc, body.message).catch(() => undefined);
    return c.json({ success: true, data });
  });

  /**
   * RPC has no reload: a new pi on the same session file loads extensions,
   * skills, prompts and settings afresh. The pages' streams close and reconnect.
   */
  const reload = async (proc: SessionProcess): Promise<void> => {
    if (proc.running || proc.compacting) fail(409, "Wait for the current response to finish before reloading.");
    const sessionFile = proc.sessionFile && (await isFile(proc.sessionFile)) ? proc.sessionFile : undefined;
    await ctx.processes.close(proc.sessionId);
    await ctx.processes.open(
      sessionFile ? { sessionFile, cwd: proc.cwd, sessionId: proc.sessionId } : { cwd: proc.cwd, sessionId: proc.sessionId },
    );
  };

  /** pi's state plus what Pi Web's state also carried: context use, active time, queue, extension statuses and widgets. */
  const liveState = async (proc: SessionProcess, withSystemPrompt = true): Promise<Record<string, unknown>> => {
    const [state, stats, systemPrompt] = await Promise.all([
      proc.client.request({ type: "get_state" }) as Promise<Record<string, unknown>>,
      proc.client.request({ type: "get_session_stats" }).catch(() => null) as Promise<{ contextUsage?: unknown } | null>,
      withSystemPrompt ? systemPromptOf(proc) : undefined,
    ]);
    const adapter = adapterOf(proc);
    const file = typeof state.sessionFile === "string" ? state.sessionFile : proc.sessionFile;
    return {
      ...state,
      contextUsage: stats?.contextUsage ?? null,
      totalActiveMs: (await sessionTotalActiveMs(file)) ?? 0,
      ...adapter.liveState(),
      ...adapter.display.state(),
      ...(systemPrompt === undefined ? {} : { systemPrompt }),
    };
  };

  app.get("/api/agent/:id", async (c) => {
    const proc = ctx.processes.get(parseId(c.req.param("id")));
    if (!proc) return c.json({ running: false });
    const state = await liveState(proc, c.req.query("systemPrompt") !== "0");
    return c.json({ running: true, state });
  });

  app.get("/api/sessions/:id/state", async (c) => {
    const id = parseId(c.req.param("id"));
    const proc = ctx.processes.get(id);
    if (proc) return c.json({ running: true, state: await liveState(proc) });
    if (!ctx.remote?.ownsSession(id) && !(await findSessionFile(await sessionsDir(ctx.config), id))) fail(404, "Session not found");
    return c.json({ running: false });
  });

  app.post("/api/agent/:id/lease", (c) => {
    const id = parseId(c.req.param("id"));
    const alive = ctx.processes.lease(id);
    const proc = ctx.processes.get(id);
    c.header("Cache-Control", "no-store");
    return c.json({
      success: true,
      running: alive && Boolean(proc?.running || proc?.compacting),
      awaitingInput: alive && (proc?.dialogs.size ?? 0) > 0,
      subagentsActive: ctx.processes.activeSubagents().some((run) => run.parentSessionId === id),
    });
  });

  // Opening the stream starts the session's pi when it is not running: that
  // is how a page resumes a session stopped while idle.
  app.get("/api/agent/:id/events", async (c) => {
    const { holder } = readQuery(c, z.object({ holder: z.string().max(200).optional() }));
    const id = parseId(c.req.param("id"));
    let proc: SessionProcess | undefined;
    let startupError: string | undefined;
    let cwdMissing = false;
    try {
      proc = await sessionProcess(id);
    } catch (error) {
      cwdMissing = error instanceof HTTPException && error.status === 400;
      if (!(error instanceof ProcessError) && !cwdMissing) throw error;
      startupError = error instanceof Error ? error.message : undefined;
    }
    return sse(c, (sink) => {
      if (cwdMissing) {
        // Readable, never running: the composer names the missing folder from its own requests.
        sink.send({ type: "connected", sessionId: id, isStreaming: false, pendingExtensionUiIds: [] });
        const heartbeat = setInterval(() => sink.send({ type: "heartbeat" }), HEARTBEAT_MS);
        return () => clearInterval(heartbeat);
      }
      if (!proc) {
        sink.send({ type: "startup_error", errorMessage: startupError ?? "pi could not start this session." });
        sink.close();
        return undefined;
      }
      const watched = proc;
      // The end of a run while a subagent of the session still works is no end of the task: no chime yet (Pi Web's withSubagentsActive).
      const mark = (event: { type: string }) =>
        (event.type === "prompt_done" || event.type === "agent_settled") && ctx.processes.activeSubagents().some((run) => run.parentSessionId === watched.sessionId)
          ? { ...event, subagentsActive: true }
          : event;
      const leave = adapterOf(watched).connect({ send: (event) => sink.send(mark(event)), close: () => sink.close() });
      // A workflow run lets a page that shows the session answer a dialog first.
      watched.watchers++;
      // As data, not an SSE comment: the page's watchdog counts these.
      const heartbeat = setInterval(() => sink.send({ type: "heartbeat" }), HEARTBEAT_MS);
      return () => {
        clearInterval(heartbeat);
        watched.watchers--;
        leave();
      };
    }, { isDroppable: isDroppableEvent, debug: { kind: "agent", sessionId: id, holder } });
  });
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
  if (type === "set_sandbox" || type === "get_tools" || type === "set_tools") fail(409, "This is set on the remote PC.");
  if (type === "fork" || type === "clone" || type === "navigate_tree") fail(409, "Not available for a remote session.");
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
    replacement: adapter.holding === "copied" ? "fork" : null,
  };
}

function parseId(id: string): string {
  const parsed = SessionIdSchema.safeParse(id);
  if (!parsed.success) fail(400, "Invalid session id");
  return parsed.data;
}

async function forward(adapter: SessionAdapter, command: RpcCommand): Promise<unknown> {
  if (command.type === "prompt" || command.type === "steer" || command.type === "follow_up") {
    const imageError = validateAgentImages(command.images);
    if (imageError) throw new HTTPException(400, { res: Response.json({ error: imageError, ...promptRejected(command.type) }, { status: 400 }) });
    if (isBridgeCommand(command.message)) fail(400, "This command is Pi2Web's own.");
  }
  const timeoutMs = UNBOUNDED_COMMANDS.has(command.type) ? 0 : 30_000;
  try {
    const data = await adapter.send(command, timeoutMs);
    return command.type === "get_commands" ? withoutBridgeCommand(data) : data;
  } catch (error) {
    // pi's own refusal ("Model not found") is meant for the user; anything else is internal.
    if (error instanceof RpcCommandError) {
      throw new HTTPException(400, { res: Response.json({ error: error.message, ...promptRejected(command.type) }, { status: 400 }) });
    }
    throw error;
  }
}

/** A prompt that never reached pi: the answer says so, and the UI keeps the draft. */
function rejectPrompt(error: unknown, type: string): never {
  // An HTTPException with its own body (a missing folder) says so already.
  if (type !== "prompt" || (error instanceof HTTPException && error.res) || !(error instanceof HTTPException || error instanceof ProcessError)) throw error;
  const { status, message } = error;
  throw new HTTPException(status, { res: Response.json({ error: message, ...promptRejected(type) }, { status }) });
}

/** The model and reasoning level the new-session bar chose; pi's own refusal reaches the user. */
async function applyModelChoice(
  proc: SessionProcess,
  choice: { provider?: string; modelId?: string; thinkingLevel?: string },
  type: string,
): Promise<void> {
  try {
    if (choice.provider && choice.modelId) await proc.client.request({ type: "set_model", provider: choice.provider, modelId: choice.modelId });
    if (choice.thinkingLevel) await proc.client.request({ type: "set_thinking_level", level: choice.thinkingLevel });
  } catch (error) {
    if (!(error instanceof RpcCommandError)) throw error;
    throw new HTTPException(400, { res: Response.json({ error: error.message, ...promptRejected(type) }, { status: 400 }) });
  }
}

async function stateSummary(proc: SessionProcess) {
  const state = (await proc.client.request({ type: "get_state" })) as {
    model?: { id: string; provider: string };
    thinkingLevel?: string;
  };
  return {
    model: state.model ? { provider: state.model.provider, modelId: state.model.id } : null,
    thinkingLevel: state.thinkingLevel,
  };
}

/** The UI keeps the draft when a prompt was not accepted. */
function promptRejected(type: string) {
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
