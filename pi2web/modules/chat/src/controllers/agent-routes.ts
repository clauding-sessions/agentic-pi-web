// /api/agent/* and /api/sessions/:id/state: start a session's pi, send it
// commands, stream its events. Paths and JSON shapes follow the API contract
// (docs/api-contract.md); the work is the chat service's.
//   POST /api/agent/new            { cwd, type, provider?, modelId?, thinkingLevel?, toolNames?, sandbox?, … }
//   POST /api/agent/:id            any composer command → { success, data }
//   GET  /api/agent/:id            { running, state? } (?systemPrompt=0: without it)
//   GET  /api/sessions/:id/state   the same, 404 for an unknown session
//   POST /api/agent/:id/lease      reset the idle timer → { running, awaitingInput, subagentsActive }
//   GET  /api/agent/:id/events     the session's SSE stream
import { fail, readJson, readQuery, sse, type App } from "@pi2web/server";
import { z } from "zod";
import {
  CloneCommandSchema,
  CommandSchema,
  ForkCommandSchema,
  GetSandboxSchema,
  GetToolsSchema,
  NavigateTreeSchema,
  NewSessionSchema,
  SessionIdSchema,
  SetSandboxSchema,
  SetToolsSchema,
  UiResponseSchema,
} from "../models/schemas.ts";
import type { ChatService } from "../services/chat-service.ts";
import { HEARTBEAT_MS, isDroppableEvent } from "../services/events.ts";

const AgentCommandBody = z.union([UiResponseSchema, ForkCommandSchema, CloneCommandSchema, NavigateTreeSchema, GetToolsSchema, SetToolsSchema, GetSandboxSchema, SetSandboxSchema, CommandSchema]);
const EventsQuery = z.object({ holder: z.string().max(200).optional() });

export function agentRoutes(app: App, chat: ChatService): void {
  app.post("/api/agent/new", async (c) => {
    const { cwd, type, provider, modelId, thinkingLevel, toolNames, sandbox, ...command } = await readJson(c, NewSessionSchema);
    const started = await chat.start({ cwd, type, provider, modelId, thinkingLevel, toolNames, sandbox, command });
    return c.json({ success: true, ...started });
  });

  app.post("/api/agent/:id", async (c) => {
    const id = sessionIdOf(c.req.param("id"));
    const body = await readJson(c, AgentCommandBody);
    if (body.type === "extension_ui_response") {
      const { type: _type, id: requestId, ...response } = body;
      await chat.respondUi(id, requestId, response);
      return c.json({ success: true, data: null });
    }
    // pi's RPC cannot ask an extension for argument completions (docs/proposals/rpc-argument-completions.md).
    if (body.type === "get_argument_completions") return c.json({ success: true, data: null });
    return c.json({ success: true, data: await chat.command(id, body) });
  });

  app.get("/api/agent/:id", async (c) => {
    const state = await chat.runningState(sessionIdOf(c.req.param("id")), c.req.query("systemPrompt") !== "0");
    return c.json(state ? { running: true, state } : { running: false });
  });

  app.get("/api/sessions/:id/state", async (c) => {
    const id = sessionIdOf(c.req.param("id"));
    const state = await chat.runningState(id);
    if (state) return c.json({ running: true, state });
    if (!(await chat.exists(id))) fail(404, "Session not found");
    return c.json({ running: false });
  });

  app.post("/api/agent/:id/lease", (c) => {
    const lease = chat.lease(sessionIdOf(c.req.param("id")));
    c.header("Cache-Control", "no-store");
    return c.json({ success: true, ...lease });
  });

  app.get("/api/agent/:id/events", async (c) => {
    const { holder } = readQuery(c, EventsQuery);
    const id = sessionIdOf(c.req.param("id"));
    const stream = await chat.openStream(id);
    return sse(
      c,
      (sink) => {
        if (stream.kind === "failed") {
          sink.send({ type: "startup_error", errorMessage: stream.message || "pi could not start this session." });
          sink.close();
          return undefined;
        }
        let leave = () => {};
        if (stream.kind === "live") {
          leave = stream.connect(sink);
        } else {
          // Readable, never running: the composer names the missing folder from its own requests.
          sink.send({ type: "connected", sessionId: id, isStreaming: false, pendingExtensionUiIds: [] });
        }
        // As data, not an SSE comment: the page's watchdog counts these.
        const heartbeat = setInterval(() => sink.send({ type: "heartbeat" }), HEARTBEAT_MS);
        return () => {
          clearInterval(heartbeat);
          leave();
        };
      },
      { isDroppable: isDroppableEvent, debug: { kind: "agent", sessionId: id, holder } },
    );
  });
}

function sessionIdOf(id: string): string {
  const parsed = SessionIdSchema.safeParse(id);
  if (!parsed.success) fail(400, "Invalid session id");
  return parsed.data;
}
