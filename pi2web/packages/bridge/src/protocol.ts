// The bridge channel's frames: one JSON object per LF-terminated line over a
// Unix socket. Both ends validate every frame they read; a frame that does not
// parse ends the connection.
import { z } from "zod";

export const BRIDGE_PROTOCOL = 1;

/** Environment variables pi gets from the server; the extension removes them at once. */
export const ENV_SOCKET = "P2W_BRIDGE_SOCKET";
export const ENV_KEY_FILE = "P2W_BRIDGE_KEY_FILE";

/** The hello must fit in one small line; checked before any larger buffer exists. */
export const MAX_HELLO_BYTES = 1024;
/** A system prompt carries the context files, so frames after the hello may be large. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const MAX_ERROR_CHARS = 500;

const LaunchIdSchema = z.string().regex(/^[0-9a-f]{32}$/);
const TokenSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** The key file's content: which launch this is and its secret. */
export const KeySchema = z.object({ id: LaunchIdSchema, token: TokenSchema }).strict();
export type BridgeKey = z.infer<typeof KeySchema>;

export const HelloSchema = z
  .object({ type: z.literal("hello"), protocol: z.number().int(), id: LaunchIdSchema, token: TokenSchema, pid: z.number().int().positive() })
  .strict();
export const WelcomeSchema = z.object({ type: z.literal("welcome"), protocol: z.number().int() }).strict();

const MethodSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const RequestIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const FrameSchema = z.union([
  z.object({ type: z.literal("request"), id: RequestIdSchema, method: MethodSchema, params: z.unknown().optional() }).strict(),
  z.object({ type: z.literal("response"), id: RequestIdSchema, ok: z.literal(true), result: z.unknown().optional() }).strict(),
  z.object({ type: z.literal("response"), id: RequestIdSchema, ok: z.literal(false), error: z.string().max(MAX_ERROR_CHARS) }).strict(),
  z.object({ type: z.literal("event"), name: MethodSchema, data: z.unknown().optional() }).strict(),
]);
export type Frame = z.infer<typeof FrameSchema>;

const SessionIdSchema = z.string().min(1).max(200);
const PathSchema = z.string().min(1).max(4096);

/** What the server can ask the bridge, with the answer it accepts. */
export const SERVER_METHODS = {
  ping: { params: z.undefined(), result: z.object({ sessionId: SessionIdSchema }).strict() },
  /** pi's current system prompt (`ctx.getSystemPrompt()`). */
  get_system_prompt: { params: z.undefined(), result: z.object({ systemPrompt: z.string() }).strict() },
  /** Whether an extension asked to keep the session alive (Pi Web's liveness registry). */
  liveness: { params: z.undefined(), result: z.object({ active: z.boolean() }).strict() },
} as const;
export type ServerMethod = keyof typeof SERVER_METHODS;
export type ServerMethodResult<M extends ServerMethod> = z.infer<(typeof SERVER_METHODS)[M]["result"]>;

/** pi's `session_start` reasons. */
export const SessionReasonSchema = z.enum(["startup", "reload", "new", "resume", "fork"]);

/** What the bridge tells the server without being asked. */
export const BridgeEventSchema = z.discriminatedUnion("name", [
  /** The process serves this session now: sent at every `session_start`. */
  z
    .object({
      name: z.literal("session"),
      data: z.object({ reason: SessionReasonSchema, sessionId: SessionIdSchema, sessionFile: PathSchema.optional() }).strict(),
    })
    .strict(),
]);
export type BridgeEvent = z.infer<typeof BridgeEventSchema>;
