// What the server accepts from a bridge. The bridge runs inside pi, next to
// extensions and tools the agent drives, so every frame is checked like
// outside input.
import { z } from "zod";
import { BRIDGE_PROTOCOL, MAX_ERROR_LENGTH, MAX_ID_LENGTH, type BridgeEvents, type BridgeMethods, type Frame } from "./protocol.ts";

const Id = z.string().min(1).max(MAX_ID_LENGTH);
const Name = z.string().min(1).max(64);
const Path = z.string().max(4096);

const Hello = z.object({
  type: z.literal("hello"),
  protocol: z.literal(BRIDGE_PROTOCOL),
  token: z.string().regex(/^[\w-]{43}$/),
  pid: z.number().int().positive(),
});

const BridgeFrame = z.discriminatedUnion("type", [
  z.object({ type: z.literal("request"), id: Id, method: Name, params: z.unknown().optional() }),
  z.object({ type: z.literal("response"), id: Id, result: z.unknown().optional(), error: z.string().max(MAX_ERROR_LENGTH).optional() }),
  z.object({ type: z.literal("event"), event: Name, data: z.unknown().optional() }),
]);

/** Before the hello is accepted: only a hello. */
export function parseHello(value: unknown): Frame | undefined {
  const parsed = Hello.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** After the hello: requests, answers and events; never a second hello. */
export function parseBridgeFrame(value: unknown): Frame | undefined {
  const parsed = BridgeFrame.safeParse(value);
  return parsed.success ? (parsed.data as Frame) : undefined;
}

export const RESULTS: { [M in keyof BridgeMethods]: z.ZodType<BridgeMethods[M]["result"]> } = {
  ping: z.object({ sessionId: z.string().max(128).nullable() }),
  systemPrompt: z.object({ systemPrompt: z.string().max(4_000_000) }),
};

export const EVENTS: { [E in keyof BridgeEvents]: z.ZodType<BridgeEvents[E]> } = {
  session: z.object({ reason: Name, sessionId: z.string().min(1).max(128), sessionFile: Path.nullable(), cwd: Path }),
};
