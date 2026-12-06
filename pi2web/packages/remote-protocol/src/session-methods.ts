// Control methods of protocol 1.5 (T14.11) that act on one running session of
// the remote PC through its pi: what the orchestrator cannot send as a pi
// command because pi has none for it. Each is answered by the session's bridge
// on the PC, under the PC's own rules (a sandbox the PC requires stays on).
// - `session.title`: the session's model names it from its first message (T12.8/1).
// - `session.tools.get|set`: the composer's tool choice (T12.4/5); a pin with
//   no tool leaves the session without tools, as at the start.
// - `session.sandbox.get|set`: on or off and the network; the folders come
//   from the PC's grant list, never from the orchestrator (PLAN E48).
// - `session.copy`: fork and clone (T12.4/6): pi's SessionManager on the PC
//   copies a branch of the session's file into a new session in its folder.
// - `session.action.prepare|outcome`: an action pi gives only to commands
//   (navigate_tree), started by the orchestrator's prompt with the token, as
//   here (PLAN E31).
import { z } from "zod";
import { SessionIdSchema } from "./common.ts";
import { LIMITS } from "./limits.ts";

/** The first message, as much as a title needs (the title rules read 800 characters of it). */
export const TITLE_MESSAGE_CHARS = 8_000;
const TITLE_CHARS = 200;
/** pi's tools a session lists at most, and the description kept of each. */
export const SESSION_TOOLS = 500;
export const TOOL_DESCRIPTION_CHARS = 2_000;

const Session = { sessionId: SessionIdSchema };
const ToolName = z.string().regex(/^[\w.:-]+$/).max(LIMITS.idChars);

export const SessionSandboxSchema = z.strictObject({
  enabled: z.boolean(),
  network: z.boolean(),
  state: z.enum(["off", "on", "unavailable"]),
  reason: z.string().max(500).optional(),
});

const EntryId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const Token = z.string().regex(/^[0-9a-f]{32}$/);
/** A forked message's text goes back into the composer. */
export const COPY_TEXT_CHARS = 200_000;

export const SESSION_METHODS = {
  "session.title": {
    since: 5,
    params: z.strictObject({ ...Session, message: z.string().min(1).max(TITLE_MESSAGE_CHARS) }),
    result: z.strictObject({ title: z.string().min(1).max(TITLE_CHARS).nullable() }),
  },
  "session.tools.get": {
    since: 5,
    params: z.strictObject(Session),
    result: z.strictObject({
      tools: z.array(z.strictObject({ name: ToolName, description: z.string().max(TOOL_DESCRIPTION_CHARS), active: z.boolean() })).max(SESSION_TOOLS),
    }),
  },
  "session.tools.set": {
    since: 5,
    /** Without `toolNames` the pin goes and pi's own choice applies again. */
    params: z.strictObject({ ...Session, toolNames: z.array(ToolName).max(LIMITS.toolNames).optional() }),
    result: z.strictObject({}),
  },
  "session.sandbox.get": {
    since: 5,
    params: z.strictObject(Session),
    result: SessionSandboxSchema,
  },
  "session.sandbox.set": {
    since: 5,
    params: z.strictObject({ ...Session, enabled: z.boolean(), network: z.boolean() }),
    result: SessionSandboxSchema,
  },
  "session.copy": {
    since: 5,
    /** `at`: a clone at `entryId` (null: the file's leaf); `before`: a fork that ends before the message `entryId`. */
    params: z
      .strictObject({ ...Session, position: z.enum(["at", "before"]), entryId: EntryId.nullable() })
      .refine((p) => p.position === "at" || p.entryId !== null, "a fork names its message"),
    result: z.strictObject({ sessionId: SessionIdSchema, text: z.string().max(COPY_TEXT_CHARS).optional() }),
  },
  "session.action.prepare": {
    since: 5,
    params: z.strictObject({ ...Session, action: z.strictObject({ action: z.literal("navigate_tree"), targetId: EntryId, summarize: z.boolean().optional() }) }),
    result: z.strictObject({ token: Token }),
  },
  "session.action.outcome": {
    since: 5,
    params: z.strictObject({ ...Session, token: Token }),
    result: z.discriminatedUnion("status", [
      z.strictObject({ status: z.literal("done"), result: z.strictObject({ cancelled: z.boolean() }) }),
      z.strictObject({ status: z.literal("failed"), message: z.string().max(300) }),
      z.strictObject({ status: z.literal("unknown") }),
    ]),
  },
} as const;

export type SessionMethod = keyof typeof SESSION_METHODS;
export type SessionSandbox = z.infer<typeof SessionSandboxSchema>;
export const SESSION_METHOD_NAMES = Object.keys(SESSION_METHODS) as SessionMethod[];
