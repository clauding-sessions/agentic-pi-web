// Field and message schemas every channel shares. Objects are strict: an
// unknown field is refused, so a peer sends a newer field only when the
// negotiated minor version has it (version.ts).
import { z } from "zod";
import { LIMITS } from "./limits.ts";

/** Sequence number of a reliable frame: 1, 2, 3, … per stream and direction. */
export const SeqSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** The last sequence number received; 0 before the first. */
export const ReceivedSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** pi's session ids (UUIDs) and the like; never a path. */
export const SessionIdSchema = z.string().regex(/^[\w.-]+$/).max(LIMITS.idChars);
/** Ids one side makes up: request ids, transfer ids, ping nonces. */
export const TokenIdSchema = z.string().regex(/^[\w-]+$/).max(64);

/**
 * An absolute folder on the remote PC. Display data on the orchestrator,
 * never joined with a local path; the runner checks it against its allowed
 * folders.
 */
export const RemotePathSchema = z
  .string()
  .min(1)
  .max(LIMITS.pathChars)
  .refine((path) => path.startsWith("/") && !path.includes("\0"), "absolute path without NUL");

export const MessageTextSchema = z.string().max(LIMITS.messageChars);
/** A software version as the other side reports it, e.g. `0.4.1` or `pi 1.3.0`. */
export const SoftwareSchema = z.string().min(1).max(64);

export const PingSchema = z.strictObject({ type: z.literal("ping"), nonce: TokenIdSchema });
export const PongSchema = z.strictObject({ type: z.literal("pong"), nonce: TokenIdSchema });

/** Cumulative: everything up to and including `seq` arrived. */
export const AckSchema = z.strictObject({ type: z.literal("ack"), seq: SeqSchema });

export const BYE_REASONS = [
  "shutdown",
  // Runner only: `pi2web-runner pause` / `unpair` on the remote PC.
  "pause",
  "unpair",
  // Orchestrator only: the device was revoked, or a new connection of the same device took this channel.
  "revoked",
  "replaced",
  "protocol_error",
  "timeout",
  "limit",
] as const;

/** The last frame before a side closes the connection on purpose. */
export const ByeSchema = z.strictObject({
  type: z.literal("bye"),
  reason: z.enum(BYE_REASONS),
  message: MessageTextSchema.optional(),
});

export type Ping = z.infer<typeof PingSchema>;
export type Pong = z.infer<typeof PongSchema>;
export type Ack = z.infer<typeof AckSchema>;
export type Bye = z.infer<typeof ByeSchema>;
