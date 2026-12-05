// Turning a frame's text into a checked message. Handshake frames get their
// own readers: a hello is first checked for its version alone, so a peer
// with another major version (whose hello may look different) is refused with
// the version message instead of a schema error.
import { z } from "zod";
import { ControlToOrchestratorSchema, ControlToRunnerSchema } from "./control.ts";
import {
  OrchestratorHelloSchema,
  RefuseSchema,
  RunnerHelloSchema,
  WelcomeSchema,
  type ChannelKind,
  type OrchestratorHello,
  type Refuse,
  type RunnerHello,
  type Welcome,
} from "./handshake.ts";
import { LIMITS } from "./limits.ts";
import { SessionToOrchestratorSchema, SessionToRunnerSchema } from "./session.ts";
import { TransferMessageSchema } from "./transfer.ts";
import { ModelToOrchestratorSchema, ModelToRunnerSchema } from "./model.ts";
import { ProtocolVersionSchema, checkPeerVersion, otherRole, type Role } from "./version.ts";

export const CHANNELS = {
  control: { toRunner: ControlToRunnerSchema, toOrchestrator: ControlToOrchestratorSchema, maxFrameBytes: LIMITS.controlFrameBytes },
  session: { toRunner: SessionToRunnerSchema, toOrchestrator: SessionToOrchestratorSchema, maxFrameBytes: LIMITS.sessionFrameBytes },
  transfer: { toRunner: TransferMessageSchema, toOrchestrator: TransferMessageSchema, maxFrameBytes: LIMITS.transferFrameBytes },
  model: { toRunner: ModelToRunnerSchema, toOrchestrator: ModelToOrchestratorSchema, maxFrameBytes: LIMITS.modelFrameBytes },
} as const satisfies Record<ChannelKind, { toRunner: z.ZodType; toOrchestrator: z.ZodType; maxFrameBytes: number }>;

export type Parsed<T> = { ok: true; message: T } | { ok: false; message: string };

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** A frame after the welcome, checked against the channel's schema for its direction. */
export function parseMessage<S extends z.ZodType>(schema: S, text: string): Parsed<z.infer<S>> {
  const json = parseJson(text);
  if (!json.ok) return { ok: false, message: "Frame is not JSON." };
  const parsed = schema.safeParse(json.value);
  if (!parsed.success) return { ok: false, message: `Invalid ${describe(json.value)}.` };
  return { ok: true, message: parsed.data };
}

function describe(value: unknown): string {
  const type = typeof value === "object" && value !== null && "type" in value ? value.type : undefined;
  return typeof type === "string" && /^[a-z_]{1,32}$/.test(type) ? `${type} frame` : "frame";
}

function protocolError(message: string): Refuse {
  return { type: "refuse", reason: "protocol_error", message };
}

/**
 * The peer's first frame: its hello, or its refusal of ours.
 * - `hello`: accepted, with the negotiated minor version.
 * - `refused`: the peer sent a refusal; close.
 * - `refuse`: send this refusal and close.
 */
export type HelloRead<H> =
  | { kind: "hello"; hello: H; minor: number }
  | { kind: "refused"; refuse: Refuse }
  | { kind: "refuse"; refuse: Refuse };

function readHello<S extends typeof OrchestratorHelloSchema | typeof RunnerHelloSchema>(self: Role, schema: S, text: string): HelloRead<z.infer<S>> {
  const json = parseJson(text);
  if (!json.ok) return { kind: "refuse", refuse: protocolError("Hello is not JSON.") };
  const refused = RefuseSchema.safeParse(json.value);
  if (refused.success) return { kind: "refused", refuse: refused.data };
  const peerRole = otherRole(self);
  const head = z.looseObject({ type: z.literal("hello"), role: z.literal(peerRole), protocol: ProtocolVersionSchema }).safeParse(json.value);
  if (!head.success) return { kind: "refuse", refuse: protocolError(`Expected the ${peerRole}'s hello.`) };
  const version = checkPeerVersion(self, head.data.protocol);
  if (!version.ok) return { kind: "refuse", refuse: { type: "refuse", reason: "version", message: version.message, update: version.update } };
  const hello = schema.safeParse(json.value);
  if (!hello.success) return { kind: "refuse", refuse: protocolError(`Invalid hello from the ${peerRole}.`) };
  return { kind: "hello", hello: hello.data as z.infer<S>, minor: version.minor };
}

/** The runner reads the orchestrator's hello, the first frame on every connection. */
export function readOrchestratorHello(text: string): HelloRead<OrchestratorHello> {
  return readHello("runner", OrchestratorHelloSchema, text);
}

/** The orchestrator reads the runner's hello. */
export function readRunnerHello(text: string): HelloRead<RunnerHello> {
  return readHello("orchestrator", RunnerHelloSchema, text);
}

export const WelcomeOrRefuseSchema = z.union([WelcomeSchema, RefuseSchema]);

/** The runner reads the orchestrator's answer to its hello; the kind must match the channel it opened. */
export function readWelcome(text: string, kind: ChannelKind): Parsed<Welcome | Refuse> {
  const parsed = parseMessage(WelcomeOrRefuseSchema, text);
  if (parsed.ok && parsed.message.type === "welcome" && parsed.message.kind !== kind) {
    return { ok: false, message: `Welcome for a ${parsed.message.kind} channel on a ${kind} channel.` };
  }
  return parsed;
}
