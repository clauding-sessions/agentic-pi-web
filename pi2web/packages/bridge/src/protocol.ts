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

const ProviderIdSchema = z.string().min(1).max(200);
const LoginIdSchema = z.string().regex(/^[0-9a-f-]{36}$/);
const TextSchema = z.string().max(4096);
const UrlSchema = z.string().max(8192);

/** One provider of pi's model runtime, as the settings list it (no secret). */
export const ProviderInfoSchema = z
  .object({
    id: ProviderIdSchema,
    name: z.string().max(200),
    /** The provider's account sign-in, when it has one. */
    oauth: z.object({ name: z.string().max(200) }).strict().optional(),
    /** Whether it takes an API key through a login (not only from the environment). */
    apiKeyLogin: z.boolean(),
    /** pi's `getProviderAuthStatus()`. */
    status: z.object({ configured: z.boolean(), source: z.string().max(200).optional() }).strict(),
    modelCount: z.number().int().nonnegative(),
  })
  .strict();
export type ProviderInfo = z.infer<typeof ProviderInfoSchema>;

/** What a provider's login returns: the entry pi stores in auth.json. */
export const CredentialSchema = z.union([
  z.object({ type: z.literal("api_key"), key: z.string().max(65_536).optional(), env: z.record(z.string(), z.string().max(65_536)).optional() }).strict(),
  z.looseObject({ type: z.literal("oauth"), refresh: z.string(), access: z.string(), expires: z.number() }),
]);
export type Credential = z.infer<typeof CredentialSchema>;

/** A question a login asks (pi's `AuthPrompt`, without its signal). */
export const AuthPromptSchema = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["text", "secret", "manual_code"]), message: TextSchema, placeholder: TextSchema.optional() }).strict(),
  z
    .object({
      type: z.literal("select"),
      message: TextSchema,
      options: z.array(z.object({ id: z.string().max(200), label: TextSchema, description: TextSchema.optional() }).strict()).max(100),
    })
    .strict(),
]);
export type AuthPrompt = z.infer<typeof AuthPromptSchema>;

/** What a login reports on its way (pi's `AuthEvent`, the fields Pi2Web shows). */
export const AuthEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("auth_url"), url: UrlSchema, instructions: TextSchema.optional() }).strict(),
  z
    .object({
      type: z.literal("device_code"),
      userCode: z.string().max(200),
      verificationUri: UrlSchema,
      intervalSeconds: z.number().optional(),
      expiresInSeconds: z.number().optional(),
    })
    .strict(),
  z.object({ type: z.enum(["info", "progress"]), message: TextSchema }).strict(),
]);
export type AuthEvent = z.infer<typeof AuthEventSchema>;

/** A login may wait for a person: a device code lives 15 minutes. */
export const LOGIN_TIMEOUT_MS = 20 * 60_000;

/** What the server can ask the bridge, with the answer it accepts. */
export const SERVER_METHODS = {
  ping: { params: z.undefined(), result: z.object({ sessionId: SessionIdSchema }).strict() },
  /** pi's current system prompt (`ctx.getSystemPrompt()`). */
  get_system_prompt: { params: z.undefined(), result: z.object({ systemPrompt: z.string() }).strict() },
  /** Whether an extension asked to keep the session alive (Pi Web's liveness registry). */
  liveness: { params: z.undefined(), result: z.object({ active: z.boolean() }).strict() },
  /** Every provider of pi's model runtime, extensions' included. */
  auth_providers: { params: z.undefined(), result: z.object({ providers: z.array(ProviderInfoSchema).max(2_000) }).strict() },
  /** Runs the provider's own login; its questions come back as `auth_prompt`, its progress as `auth` events. */
  auth_login: {
    params: z.object({ loginId: LoginIdSchema, provider: ProviderIdSchema, type: z.enum(["oauth", "api_key"]), deviceId: z.uuid().optional() }).strict(),
    /** `deviceIdUsed`: the login asked for the device id it was given, so the server keeps it (pi's `deviceId` setting). */
    result: z.object({ credential: CredentialSchema, deviceIdUsed: z.literal(true).optional() }).strict(),
  },
  auth_cancel: { params: z.object({ loginId: LoginIdSchema }).strict(), result: z.object({}).strict() },
  /** pi composes the provider again after its credential changed, as its own login does. */
  auth_refresh: {
    params: z.object({ provider: ProviderIdSchema, allowNetwork: z.boolean() }).strict(),
    result: z.object({ error: TextSchema.optional() }).strict(),
  },
  /** The provider's resolved request auth (a secret), for its usage query. */
  provider_auth: {
    params: z.object({ provider: ProviderIdSchema }).strict(),
    result: z
      .object({
        baseUrl: UrlSchema.optional(),
        auth: z
          .object({ apiKey: z.string().max(65_536).optional(), headers: z.record(z.string(), z.string().max(65_536).nullable()).optional(), baseUrl: UrlSchema.optional() })
          .strict()
          .optional(),
      })
      .strict(),
  },
} as const;
export type ServerMethod = keyof typeof SERVER_METHODS;
export type ServerMethodParams<M extends ServerMethod> = z.input<(typeof SERVER_METHODS)[M]["params"]>;
export type ServerMethodResult<M extends ServerMethod> = z.infer<(typeof SERVER_METHODS)[M]["result"]>;

/** What the bridge can ask the server. */
export const BRIDGE_METHODS = {
  /** A login's question; the answer is the text or the option id. */
  auth_prompt: { params: z.object({ loginId: LoginIdSchema, prompt: AuthPromptSchema }).strict(), result: z.object({ value: z.string().max(65_536) }).strict() },
} as const;
export type BridgeMethod = keyof typeof BRIDGE_METHODS;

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
  /** A login's progress: a link to open, a device code, a message. */
  z.object({ name: z.literal("auth"), data: z.object({ loginId: LoginIdSchema, event: AuthEventSchema }).strict() }).strict(),
]);
export type BridgeEvent = z.infer<typeof BridgeEventSchema>;
