// /api/agent/*: start a session's pi, send it commands, stream its events.
// Paths and JSON shapes follow the API contract (docs/api-contract.md), so the
// copied UI talks to these routes unchanged.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { RpcCommandError, type RpcCommand } from "@pi2web/pi-rpc";
import { fail, readJson, readQuery, sse, type App, type ServerContext, type SessionProcess } from "@pi2web/server";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { CommandSchema, NewSessionSchema, SessionIdSchema, UNBOUNDED_COMMANDS, UiResponseSchema } from "./schemas.ts";

export function chatRoutes(app: App, ctx: ServerContext): void {
  app.post("/api/agent/new", async (c) => {
    const body = await readJson(c, NewSessionSchema);
    const { cwd, type, ...rest } = body;
    if (!isAbsolute(cwd) || !(await isDirectory(cwd))) {
      return c.json({ error: "Folder not found", cwdMissing: true, ...promptRejected(type) }, 400);
    }
    const proc = await ctx.processes.open({ cwd });
    const state = await stateSummary(proc);
    if (type === "ensure_session") return c.json({ success: true, sessionId: proc.sessionId, data: null, ...state });
    const data = await forward(proc, { ...rest, type });
    return c.json({ success: true, sessionId: proc.sessionId, data, ...state });
  });

  app.post("/api/agent/:id", async (c) => {
    const proc = running(ctx, c.req.param("id"));
    const body = await readJson(c, z.union([UiResponseSchema, CommandSchema]));
    if (body.type === "extension_ui_response") {
      const { type: _type, id, ...response } = body;
      await ctx.processes.respondUi(proc, id, response);
      return c.json({ success: true, data: null });
    }
    return c.json({ success: true, data: await forward(proc, body) });
  });

  app.get("/api/agent/:id", async (c) => {
    const proc = ctx.processes.get(parseId(c.req.param("id")));
    if (!proc) return c.json({ running: false });
    const state = (await proc.client.request({ type: "get_state" })) as Record<string, unknown>;
    if (c.req.query("systemPrompt") === "0") delete state.systemPrompt;
    return c.json({ running: true, state });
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
      subagentsActive: false,
    });
  });

  app.get("/api/agent/:id/events", (c) => {
    readQuery(c, z.object({ holder: z.string().max(200).optional() }));
    const proc = running(ctx, c.req.param("id"));
    return sse(c, (sink) => {
      // A reconnecting page must see dialogs that are still waiting.
      for (const request of proc.dialogs.values()) sink.send(request);
      const offEvent = proc.client.onEvent((event) => sink.send(event));
      const offUi = proc.client.onUiRequest((request) => sink.send(request));
      const offExit = ctx.processes.onExit((sessionId, crashed) => {
        if (sessionId !== proc.sessionId) return;
        sink.send({ type: "process_exit", crashed });
        sink.close();
      });
      return () => {
        offEvent();
        offUi();
        offExit();
      };
    });
  });
}

function parseId(id: string): string {
  const parsed = SessionIdSchema.safeParse(id);
  if (!parsed.success) fail(400, "Invalid session id");
  return parsed.data;
}

/** The session's process; T4.1 adds starting one from its file on disk. */
function running(ctx: ServerContext, id: string): SessionProcess {
  const proc = ctx.processes.get(parseId(id));
  if (!proc) fail(404, "Session not found");
  return proc;
}

async function forward(proc: SessionProcess, command: RpcCommand): Promise<unknown> {
  const timeoutMs = UNBOUNDED_COMMANDS.has(command.type) ? 0 : 30_000;
  try {
    return await proc.client.request(command, { timeoutMs });
  } catch (error) {
    // pi's own refusal ("Model not found") is meant for the user; anything else is internal.
    if (error instanceof RpcCommandError) {
      throw new HTTPException(400, { res: Response.json({ error: error.message, ...promptRejected(command.type) }, { status: 400 }) });
    }
    throw error;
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

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}
