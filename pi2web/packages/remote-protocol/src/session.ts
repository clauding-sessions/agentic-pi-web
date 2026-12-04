// A session's channel: one connection per open session, carrying pi's RPC
// records unchanged (pi-tower's model). Each direction is a numbered stream
// that outlives the connection: the runner keeps pi running while it is
// disconnected and resends from the orchestrator's `received` after the
// welcome; the orchestrator does the same with its commands, so a command is
// never run twice or lost. When the runner no longer has frames the
// orchestrator missed, it sends `resync`, and the orchestrator reloads the
// transcript from the session file (PLAN §7.9).
import { z } from "zod";
import { AckSchema, ByeSchema, PingSchema, PongSchema, SeqSchema } from "./common.ts";

/**
 * A record as pi wrote it or reads it (docs/rpc.md). Fields besides `type`
 * pass through: pi checks its own commands, and the orchestrator forwards
 * records to the browser as pi sent them. The runner decides which commands
 * it passes on (T12.3).
 */
export const RpcFrameSchema = z.looseObject({ type: z.string().min(1).max(64) });
export type RpcFrame = z.infer<typeof RpcFrameSchema>;

export const RpcMessageSchema = z.strictObject({ type: z.literal("rpc"), seq: SeqSchema, frame: RpcFrameSchema });

/** pi wrote a record over the frame limit; the runner did not forward it. */
export const DroppedSchema = z.strictObject({
  type: z.literal("dropped"),
  seq: SeqSchema,
  bytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

/** The pi process ended; the last frame of the stream. */
export const ExitSchema = z.strictObject({
  type: z.literal("exit"),
  seq: SeqSchema,
  code: z.number().int().nullable(),
  signal: z.string().regex(/^SIG[A-Z0-9]+$/).max(16).nullable(),
});

/**
 * Frames before `next` cannot be resent (the replay buffer dropped them):
 * the receiver continues at `next` and reloads the transcript.
 */
export const ResyncSchema = z.strictObject({ type: z.literal("resync"), next: SeqSchema });

export const SessionToRunnerSchema = z.discriminatedUnion("type", [RpcMessageSchema, AckSchema, PingSchema, PongSchema, ByeSchema]);
export const SessionToOrchestratorSchema = z.discriminatedUnion("type", [
  RpcMessageSchema,
  DroppedSchema,
  ExitSchema,
  ResyncSchema,
  AckSchema,
  PingSchema,
  PongSchema,
  ByeSchema,
]);

export type RpcMessage = z.infer<typeof RpcMessageSchema>;
export type Dropped = z.infer<typeof DroppedSchema>;
export type Exit = z.infer<typeof ExitSchema>;
export type SessionToRunner = z.infer<typeof SessionToRunnerSchema>;
export type SessionToOrchestrator = z.infer<typeof SessionToOrchestratorSchema>;

/** Frames that take a sequence number and are resent after a reconnect. */
export function isNumbered(message: SessionToRunner | SessionToOrchestrator): message is RpcMessage | Dropped | Exit {
  return message.type === "rpc" || message.type === "dropped" || message.type === "exit";
}
