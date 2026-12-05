// Opening a connection, on every channel:
//
//   orchestrator → hello (its version)
//   runner       → hello (its version, which channel it opens)
//   orchestrator → welcome | refuse
//
// The orchestrator speaks first because in TLS 1.3 the runner's handshake
// ends before the orchestrator has checked the device certificate: the runner
// sends nothing until it has the orchestrator's hello. Either side refuses a
// different major version with a message that names the side to update.
import { z } from "zod";
import { MessageTextSchema, ReceivedSchema, SessionIdSchema, SoftwareSchema, TokenIdSchema } from "./common.ts";
import { ProtocolVersionSchema } from "./version.ts";

export const CHANNEL_KINDS = ["control", "session", "transfer", "model"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export const OrchestratorHelloSchema = z.strictObject({
  type: z.literal("hello"),
  role: z.literal("orchestrator"),
  protocol: ProtocolVersionSchema,
  software: SoftwareSchema,
});

/** Which channel the runner opens on this connection. */
export const ChannelOpenSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("control") }),
  // `received`: the last sequence number the runner has from the orchestrator on this session's stream.
  z.strictObject({ kind: z.literal("session"), sessionId: SessionIdSchema, received: ReceivedSchema }),
  // A transfer the control channel announced (T12.4).
  z.strictObject({ kind: z.literal("transfer"), transferId: TokenIdSchema }),
  // 1.3: one call of the orchestrator's models (model.ts), opened by the runner when its pi asks.
  z.strictObject({ kind: z.literal("model"), callId: TokenIdSchema }),
]);

export const RunnerHelloSchema = z.strictObject({
  type: z.literal("hello"),
  role: z.literal("runner"),
  protocol: ProtocolVersionSchema,
  software: SoftwareSchema,
  /** pi's version, or null when pi is missing or did not answer. */
  pi: SoftwareSchema.nullable(),
  channel: ChannelOpenSchema,
});

/** `minor`: the negotiated minor version, the lower of both. */
export const WelcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ type: z.literal("welcome"), kind: z.literal("control"), minor: z.number().int().min(0).max(65535) }),
  // `received`: the last sequence number the orchestrator has from the runner on this stream; the runner resends from there.
  z.strictObject({
    type: z.literal("welcome"),
    kind: z.literal("session"),
    minor: z.number().int().min(0).max(65535),
    received: ReceivedSchema,
  }),
  z.strictObject({ type: z.literal("welcome"), kind: z.literal("transfer"), minor: z.number().int().min(0).max(65535) }),
  z.strictObject({ type: z.literal("welcome"), kind: z.literal("model"), minor: z.number().int().min(0).max(65535) }),
]);

export const REFUSE_REASONS = [
  "version",
  // The control channel is already open, or a second runner process of the device dials in.
  "busy",
  "unknown_session",
  "unknown_transfer",
  "protocol_error",
  // 1.3: a model channel of a device that uses its own logins, or too many calls at once.
  "not_allowed",
] as const;

/** Either side, instead of its hello or welcome; the connection closes after it. */
export const RefuseSchema = z.strictObject({
  type: z.literal("refuse"),
  reason: z.enum(REFUSE_REASONS),
  message: MessageTextSchema,
  /** With reason `version`: the side whose software is older. */
  update: z.enum(["orchestrator", "runner"]).optional(),
});

export type OrchestratorHello = z.infer<typeof OrchestratorHelloSchema>;
export type RunnerHello = z.infer<typeof RunnerHelloSchema>;
export type ChannelOpen = z.infer<typeof ChannelOpenSchema>;
export type Welcome = z.infer<typeof WelcomeSchema>;
export type Refuse = z.infer<typeof RefuseSchema>;
