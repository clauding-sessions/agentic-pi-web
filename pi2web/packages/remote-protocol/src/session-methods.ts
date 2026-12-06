// Control methods of protocol 1.5 (T14.11) that act on one running session of
// the remote PC through its pi: what the orchestrator cannot send as a pi
// command because pi has none for it. `session.title`: the session's model
// names it from its first message, on the PC (T12.8/1).
import { z } from "zod";
import { SessionIdSchema } from "./common.ts";

/** The first message, as much as a title needs (the title rules read 800 characters of it). */
export const TITLE_MESSAGE_CHARS = 8_000;
const TITLE_CHARS = 200;

export const SESSION_METHODS = {
  "session.title": {
    since: 5,
    params: z.strictObject({ sessionId: SessionIdSchema, message: z.string().min(1).max(TITLE_MESSAGE_CHARS) }),
    result: z.strictObject({ title: z.string().min(1).max(TITLE_CHARS).nullable() }),
  },
} as const;

export type SessionMethod = keyof typeof SESSION_METHODS;
export const SESSION_METHOD_NAMES = Object.keys(SESSION_METHODS) as SessionMethod[];
