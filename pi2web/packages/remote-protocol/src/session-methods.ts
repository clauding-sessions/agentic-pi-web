// Control methods of protocol 1.5 (T14.11) that act on one running session of
// the remote PC through its pi: what the orchestrator cannot send as a pi
// command because pi has none for it. Each is answered by the session's bridge
// on the PC, under the PC's own rules (a sandbox the PC requires stays on).
// - `session.title`: the session's model names it from its first message (T12.8/1).
// - `session.tools.get|set`: the composer's tool choice (T12.4/5); a pin with
//   no tool leaves the session without tools, as at the start.
// - `session.sandbox.get|set`: on or off and the network; the folders come
//   from the PC's grant list, never from the orchestrator (PLAN E48).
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
} as const;

export type SessionMethod = keyof typeof SESSION_METHODS;
export type SessionSandbox = z.infer<typeof SessionSandboxSchema>;
export const SESSION_METHOD_NAMES = Object.keys(SESSION_METHODS) as SessionMethod[];
