// A transfer channel: one short-lived connection per file upload or
// download, announced on the control channel (T12.4), so a large file does not
// hold up a session's events. The sender numbers its chunks; `end` carries the
// size and SHA-256 of the whole file, which the receiver checks before it
// keeps the file. A transfer is not resumed: after a disconnect it starts over.
import { z } from "zod";
import { AckSchema, ByeSchema, MessageTextSchema, PingSchema, PongSchema, SeqSchema } from "./common.ts";
import { LIMITS } from "./limits.ts";

/** Base64 of at most `transferChunkBytes` bytes. */
export const ChunkSchema = z.strictObject({
  type: z.literal("chunk"),
  seq: SeqSchema,
  data: z
    .base64()
    .min(1)
    .max(Math.ceil(LIMITS.transferChunkBytes / 3) * 4),
});

export const EndSchema = z.strictObject({
  type: z.literal("end"),
  seq: SeqSchema,
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

/** Either side gives up; the receiver discards what it has. */
export const AbortSchema = z.strictObject({ type: z.literal("abort"), message: MessageTextSchema });

/** Both directions use the same messages: the sender sends chunks and end, the receiver acks. */
export const TransferMessageSchema = z.discriminatedUnion("type", [ChunkSchema, EndSchema, AbortSchema, AckSchema, PingSchema, PongSchema, ByeSchema]);
export type TransferMessage = z.infer<typeof TransferMessageSchema>;
