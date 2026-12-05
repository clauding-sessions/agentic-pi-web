// The orchestrator's models for a remote PC (1.3, T12.6, PLAN §7.6). In the
// device's "orchestrator" mode, `session.start` carries the offer: the
// orchestrator's models with what pi needs to list and size them, never a
// credential. The runner's pi registers them under their own provider ids
// and streams each request over a model channel: one connection per call,
// opened by the runner, which sends `call` (the request) and maybe `cancel`;
// the orchestrator answers with the response's events, `partial` stripped
// (pi-agent-core's proxy format), and the final message in `done` or `error`.
// A call is not resumed: after a disconnect pi retries it.
import { z } from "zod";
import { ByeSchema, MessageTextSchema, PingSchema, PongSchema } from "./common.ts";
import { LIMITS } from "./limits.ts";

export const MODEL_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const ThinkingLevel = z.enum(MODEL_THINKING_LEVELS);

/** pi's provider ids (`anthropic`, `openai-codex`, a models.json name). */
export const ProviderIdSchema = z.string().regex(/^[\w.-]+$/).max(100);
export const ModelIdSchema = z.string().min(1).max(200).refine((id) => !/[\0\n\r]/.test(id), "model id");

const Price = z.number().nonnegative().max(1e9);
const Tokens = z.number().int().positive().max(100_000_000);

export const OfferedModelSchema = z.strictObject({
  id: ModelIdSchema,
  name: z.string().min(1).max(200),
  reasoning: z.boolean(),
  thinkingLevelMap: z.partialRecord(ThinkingLevel, z.string().max(64).nullable()).optional(),
  input: z.array(z.enum(["text", "image"])).min(1).max(2),
  cost: z.strictObject({ input: Price, output: Price, cacheRead: Price, cacheWrite: Price }),
  contextWindow: Tokens,
  maxTokens: Tokens,
});

export const ModelOfferSchema = z
  .strictObject({
    providers: z.array(z.strictObject({ id: ProviderIdSchema, models: z.array(OfferedModelSchema).min(1).max(LIMITS.offeredModels) })).max(LIMITS.offeredProviders),
  })
  .refine((offer) => offer.providers.reduce((n, p) => n + p.models.length, 0) <= LIMITS.offeredModels, "too many models")
  .refine((offer) => new Set(offer.providers.map((p) => p.id)).size === offer.providers.length, "a provider twice");

export type OfferedModel = z.infer<typeof OfferedModelSchema>;
export type ModelOffer = z.infer<typeof ModelOfferSchema>;

/** The request options that cross: provider-neutral ones only, never a key, header, URL or environment. */
export const ModelCallOptionsSchema = z.strictObject({
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: Tokens.optional(),
  reasoning: ThinkingLevel.exclude(["off"]).optional(),
  cacheRetention: z.enum(["none", "short", "long"]).optional(),
  /** pi's session id, for providers that cache or route by it. */
  sessionId: z.string().min(1).max(200).regex(/^[\w.:-]+$/).optional(),
  thinkingBudgets: z.partialRecord(z.enum(["minimal", "low", "medium", "high"]), z.number().int().nonnegative().max(10_000_000)).optional(),
  toolChoice: z.enum(["auto", "none"]).optional(),
});
export type ModelCallOptions = z.infer<typeof ModelCallOptionsSchema>;

/** pi's normalized transcript (system, user, assistant and tool result messages); pi on the orchestrator checks the rest. */
const TranscriptMessage = z.looseObject({ role: z.enum(["system", "user", "assistant", "toolResult"]) });

export const ModelCallSchema = z.strictObject({
  type: z.literal("call"),
  provider: ProviderIdSchema,
  modelId: ModelIdSchema,
  options: ModelCallOptionsSchema,
  context: z.strictObject({ messages: z.array(TranscriptMessage).max(LIMITS.transcriptMessages) }),
});

/** The runner's pi stopped the request. */
export const ModelCancelSchema = z.strictObject({ type: z.literal("cancel") });

const Index = z.number().int().nonnegative().max(10_000);
/** An assistant message as pi-ai builds it; pi on the runner takes it as the orchestrator's pi made it. */
const AssistantMessage = z.looseObject({ role: z.literal("assistant") });

/** The events of pi-ai's AssistantMessageEventStream without `partial`; the receiver rebuilds it. */
export const ModelStreamEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start"), message: AssistantMessage }),
  z.strictObject({ type: z.enum(["text_start", "thinking_start"]), contentIndex: Index }),
  z.strictObject({ type: z.enum(["text_delta", "thinking_delta", "toolcall_delta"]), contentIndex: Index, delta: z.string() }),
  z.strictObject({ type: z.enum(["text_end", "thinking_end"]), contentIndex: Index, signature: z.string().optional() }),
  z.strictObject({ type: z.literal("toolcall_start"), contentIndex: Index, id: z.string().max(LIMITS.idChars * 4), name: z.string().max(LIMITS.idChars * 4) }),
  z.strictObject({ type: z.literal("toolcall_end"), contentIndex: Index, toolCall: z.looseObject({ type: z.literal("toolCall") }) }),
  z.strictObject({ type: z.literal("done"), reason: z.enum(["stop", "length", "toolUse", "deferred"]), message: AssistantMessage }),
  z.strictObject({ type: z.literal("error"), reason: z.enum(["aborted", "error"]), message: AssistantMessage }),
]);
export type ModelStreamEvent = z.infer<typeof ModelStreamEventSchema>;

export const ModelEventSchema = z.strictObject({ type: z.literal("event"), event: ModelStreamEventSchema });

/** Why the orchestrator ends a call without an answer of the model (before `start`). */
export const ModelRefusalSchema = z.strictObject({ type: z.literal("refused"), message: MessageTextSchema });

export const ModelToOrchestratorSchema = z.discriminatedUnion("type", [ModelCallSchema, ModelCancelSchema, PingSchema, PongSchema, ByeSchema]);
export const ModelToRunnerSchema = z.discriminatedUnion("type", [ModelEventSchema, ModelRefusalSchema, PingSchema, PongSchema, ByeSchema]);

export type ModelCall = z.infer<typeof ModelCallSchema>;
export type ModelToOrchestrator = z.infer<typeof ModelToOrchestratorSchema>;
export type ModelToRunner = z.infer<typeof ModelToRunnerSchema>;
