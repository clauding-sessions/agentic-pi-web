// The control channel: one per device. The orchestrator asks, the runner
// answers; the runner also pushes its status after the welcome and on every
// change. Requests are not numbered: a request id the runner has answered
// before gets the same answer again, so a request resent after a reconnect
// does not run twice. State the orchestrator needs after a reconnect comes as
// a full status, not as a replay.
//
// Methods that later tasks add (files, Git, session lists, maintenance)
// come with a minor version; a runner answers a method it does
// not know with `unsupported_method`.
import { z } from "zod";
import { MessageTextSchema, ReceivedSchema, RemotePathSchema, SessionIdSchema, SoftwareSchema, TokenIdSchema, ByeSchema, PingSchema, PongSchema } from "./common.ts";
import { LIMITS } from "./limits.ts";
import { CertificatePemSchema, KeyPinSchema, PublicKeySchema, SignatureSchema } from "./pairing.ts";
import { WORKSPACE_METHODS } from "./workspace.ts";
import { WORKSPACE_WRITE_METHODS } from "./workspace-write.ts";
import { ModelOfferSchema } from "./model.ts";
import { MAINTENANCE_METHODS, RunnerInstallSchema } from "./maintenance.ts";
import { PC_MODEL_METHODS } from "./pc-models.ts";
import { SESSION_METHODS } from "./session-methods.ts";

const ModelFields = {
  provider: z.string().min(1).max(200).optional(),
  modelId: z.string().min(1).max(500).optional(),
  thinkingLevel: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
};

export const SessionStartParamsSchema = z.strictObject({
  /** One of the runner's allowed folders or a folder inside one. */
  cwd: RemotePathSchema,
  /** Resume this session of the remote PC; without it pi starts a new one. */
  sessionId: SessionIdSchema.optional(),
  ...ModelFields,
  /** The composer's tool preset; `[]` is Chat only. */
  toolNames: z.array(z.string().regex(/^[\w.:-]+$/).max(LIMITS.idChars)).max(LIMITS.toolNames).optional(),
  /** 1.3: the device uses the orchestrator's models; sent only on a connection that negotiated 1.3. */
  models: ModelOfferSchema.optional(),
});

export const SESSION_STATES = ["starting", "idle", "running", "awaiting_input", "exited"] as const;

export const RunnerSessionSchema = z.strictObject({
  sessionId: SessionIdSchema,
  cwd: RemotePathSchema,
  state: z.enum(SESSION_STATES),
  /** The last sequence number the runner sent on the session's stream. */
  sent: ReceivedSchema,
});

export const RunnerStatusSchema = z.strictObject({
  software: SoftwareSchema,
  pi: SoftwareSchema.nullable(),
  platform: z.enum(["linux", "darwin"]),
  /** The allowed folders, set on the remote PC. */
  folders: z.array(RemotePathSchema).max(LIMITS.folders),
  sessions: z.array(RunnerSessionSchema).max(LIMITS.sessions),
  /** 1.2: the rights the remote PC set (sandbox, tool approvals, remote maintenance), for Settings › Remote. */
  rights: z.strictObject({ sandbox: z.boolean(), approvals: z.boolean(), maintenance: z.boolean() }).optional(),
  /** 1.4: how the runner is installed, for its self-update (maintenance.ts). */
  install: RunnerInstallSchema.optional(),
});

const Empty = z.strictObject({});

/** Each method's parameters and result, and the minor version that added it. */
export const METHODS = {
  "status.get": { since: 0, params: Empty, result: RunnerStatusSchema },
  "session.start": { since: 0, params: SessionStartParamsSchema, result: z.strictObject({ sessionId: SessionIdSchema }) },
  "session.stop": { since: 0, params: z.strictObject({ sessionId: SessionIdSchema }), result: Empty },
  // Renewing the device certificate (T12.2): the runner makes a new key and signs this connection's
  // TLS exporter value with it; the orchestrator sends the certificate the CA signed for that key.
  "device.key": { since: 1, params: Empty, result: z.strictObject({ publicKey: PublicKeySchema, proof: SignatureSchema }) },
  "device.certificate": { since: 1, params: z.strictObject({ certificate: CertificatePemSchema }), result: Empty },
  // The listener keys the runner accepts: the current one, and the next one while the listener's key changes.
  "listener.pins": { since: 1, params: z.strictObject({ pins: z.array(KeyPinSchema).min(1).max(2) }), result: Empty },
  // 1.2 (T12.4): the PC's sessions, files and Git for the orchestrator's UI (workspace.ts).
  ...WORKSPACE_METHODS,
  // 1.4 (T12.7): pi's package commands and update scripts (maintenance.ts).
  ...MAINTENANCE_METHODS,
  // 1.5 (T14.11): acting on a running session through its pi (session-methods.ts).
  ...SESSION_METHODS,
  ...PC_MODEL_METHODS,
  // 1.6 (T14.13): writing in the allowed folders, the `@` index, worktrees (workspace-write.ts).
  ...WORKSPACE_WRITE_METHODS,
} as const;

export type Method = keyof typeof METHODS;
export type MethodParams<M extends Method> = z.infer<(typeof METHODS)[M]["params"]>;
export type MethodResult<M extends Method> = z.infer<(typeof METHODS)[M]["result"]>;

export function isMethod(name: string): name is Method {
  return Object.hasOwn(METHODS, name);
}

/** Whether a method may be sent on a connection with this negotiated minor version. */
export function methodAvailable(method: Method, minor: number): boolean {
  return METHODS[method].since <= minor;
}

/** A request whose method may be unknown to this side; `parseParams` checks the parameters. */
export const RequestSchema = z.strictObject({
  type: z.literal("request"),
  id: TokenIdSchema,
  method: z.string().regex(/^[a-z][\w.]*$/).max(64),
  params: z.unknown(),
});

// `conflict` (1.6): the target exists already, or a worktree has changes; sent only for the 1.6 methods.
export const ERROR_CODES = ["unsupported_method", "invalid_params", "not_allowed", "not_found", "busy", "failed", "conflict"] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ResponseSchema = z.discriminatedUnion("ok", [
  z.strictObject({ type: z.literal("response"), id: TokenIdSchema, ok: z.literal(true), result: z.unknown() }),
  z.strictObject({
    type: z.literal("response"),
    id: TokenIdSchema,
    ok: z.literal(false),
    error: z.strictObject({ code: z.enum(ERROR_CODES), message: MessageTextSchema }),
  }),
]);

export const StatusSchema = z.strictObject({ type: z.literal("status"), status: RunnerStatusSchema });

export const ControlToRunnerSchema = z.discriminatedUnion("type", [RequestSchema, PingSchema, PongSchema, ByeSchema]);
export const ControlToOrchestratorSchema = z.discriminatedUnion("type", [
  ResponseSchema,
  StatusSchema,
  PingSchema,
  PongSchema,
  ByeSchema,
]);

export type ControlRequest = z.infer<typeof RequestSchema>;
export type ControlResponse = z.infer<typeof ResponseSchema>;
export type RunnerStatus = z.infer<typeof RunnerStatusSchema>;
export type ControlToRunner = z.infer<typeof ControlToRunnerSchema>;
export type ControlToOrchestrator = z.infer<typeof ControlToOrchestratorSchema>;

export type ParamsCheck<M extends Method> =
  | { ok: true; method: M; params: MethodParams<M> }
  | { ok: false; code: "unsupported_method" | "invalid_params"; message: string };

/** The runner's check of a request: a known method with valid parameters. */
export function parseParams(request: ControlRequest): ParamsCheck<Method> {
  if (!isMethod(request.method)) return { ok: false, code: "unsupported_method", message: `Unknown method ${request.method}.` };
  const parsed = METHODS[request.method].params.safeParse(request.params);
  if (!parsed.success) return { ok: false, code: "invalid_params", message: `Invalid parameters for ${request.method}.` };
  return { ok: true, method: request.method, params: parsed.data } as ParamsCheck<Method>;
}

/** The orchestrator's check of a successful response to `method`. */
export function parseResult<M extends Method>(method: M, result: unknown): { ok: true; result: MethodResult<M> } | { ok: false; message: string } {
  const parsed = METHODS[method].result.safeParse(result);
  return parsed.success
    ? { ok: true, result: parsed.data as MethodResult<M> }
    : { ok: false, message: `Invalid result for ${method}.` };
}
