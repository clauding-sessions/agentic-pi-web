// What the server accepts from a bridge. A bridge runs inside pi, next to
// every extension pi loaded, so its lines are checked like any other input.
import { z } from "zod";
import { BRIDGE_PROTOCOL } from "./protocol.ts";

const Id = z.string().regex(/^[\w-]{1,64}$/);

export const HelloSchema = z.strictObject({
  type: z.literal("hello"),
  protocol: z.literal(BRIDGE_PROTOCOL),
  token: z.string().max(200),
  pid: z.number().int().positive(),
});

export const SessionNoticeSchema = z.strictObject({
  type: z.literal("session"),
  reason: z.enum(["startup", "reload", "new", "resume", "fork"]),
  sessionId: z.string().regex(/^[\w-]{1,128}$/),
  sessionFile: z.string().startsWith("/").max(4096).optional(),
  cwd: z.string().startsWith("/").max(4096),
});

export const ResponseSchema = z.discriminatedUnion("ok", [
  z.strictObject({ type: z.literal("response"), id: Id, ok: z.literal(true), data: z.unknown() }),
  z.strictObject({ type: z.literal("response"), id: Id, ok: z.literal(false), error: z.string().max(1000) }),
]);

export const BridgeLineSchema = z.union([SessionNoticeSchema, ResponseSchema]);

export const PingResultSchema = z.object({ sessionId: z.string() });
export const SystemPromptResultSchema = z.object({ systemPrompt: z.string() });

export const ProviderInfoSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(500),
  hasApiKeyLogin: z.boolean(),
  hasOAuth: z.boolean(),
  oauthName: z.string().max(500).optional(),
  status: z.object({ configured: z.boolean(), source: z.string().max(100).optional() }),
  modelCount: z.number().int().nonnegative(),
});
export const AuthProvidersResultSchema = z.object({ providers: z.array(ProviderInfoSchema).max(2000) });

export const UsageAnswerSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), payload: z.record(z.string(), z.unknown()) }),
  z.object({ status: z.enum(["auth-unavailable", "not-connected", "query-failed"]) }),
]);

export type ProviderInfo = z.infer<typeof ProviderInfoSchema>;
export type UsageAnswer = z.infer<typeof UsageAnswerSchema>;
export type SessionInfo = Omit<z.infer<typeof SessionNoticeSchema>, "type">;
