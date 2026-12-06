// A list of pi's models in the shape of the offer (T12.6): what pi needs to
// list and size a model, never a key, header, URL or api. The orchestrator
// builds its offer this way for a PC on its models; since 1.5 a PC on its own
// logins answers `models.list` the same way, so the model selector can show
// the PC's models before a session runs there (T12.4/7), together with the
// part of pi's settings that chooses the list and the start (scope, default
// model and reasoning level).
import { z } from "zod";
import { LIMITS } from "./limits.ts";
import { ModelOfferSchema, OfferedModelSchema, type ModelOffer, type OfferedModel } from "./model.ts";

/** One of pi's models as `get_available_models` gives it (pi-rpc's ModelInfo, structurally). */
export interface PiModelInfo {
  id: string;
  provider: string;
  name?: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  input?: string[];
  contextWindow?: number;
  [field: string]: unknown;
}

/** pi's model object as the offer carries it; undefined for one the offer cannot describe. */
export function offeredModel(model: PiModelInfo): OfferedModel | undefined {
  const m = model as PiModelInfo & { cost?: Record<string, unknown>; maxTokens?: unknown };
  const price = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
  const input = (m.input ?? ["text"]).filter((kind): kind is "text" | "image" => kind === "text" || kind === "image");
  const parsed = OfferedModelSchema.safeParse({
    id: m.id,
    name: m.name || m.id,
    reasoning: m.reasoning === true,
    ...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}),
    input: input.length > 0 ? input : ["text"],
    cost: { input: price(m.cost?.input), output: price(m.cost?.output), cacheRead: price(m.cost?.cacheRead), cacheWrite: price(m.cost?.cacheWrite) },
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
  });
  return parsed.success ? parsed.data : undefined;
}

/** The offer from pi's available models (providers with a working login), grouped by provider and bounded. */
export function buildOffer(models: readonly PiModelInfo[]): ModelOffer {
  const providers = new Map<string, OfferedModel[]>();
  let count = 0;
  for (const model of models) {
    const offered = offeredModel(model);
    if (!offered || count >= LIMITS.offeredModels || !/^[\w.-]{1,100}$/.test(model.provider)) continue;
    const list = providers.get(model.provider) ?? [];
    if (!providers.has(model.provider) && providers.size >= LIMITS.offeredProviders) continue;
    providers.set(model.provider, list);
    list.push(offered);
    count++;
  }
  return ModelOfferSchema.parse({ providers: [...providers].map(([id, list]) => ({ id, models: list })) });
}

const Setting = z.string().max(300);

/** The part of pi's global settings on the PC that chooses the selector's list and a new session's start. */
export const PcModelSettingsSchema = z.strictObject({
  enabledModels: z.array(Setting).max(200).optional(),
  defaultProvider: Setting.optional(),
  defaultModel: Setting.optional(),
  defaultThinkingLevel: Setting.optional(),
  modelThinkingLevels: z.record(Setting, z.string().max(20)).optional(),
});
export type PcModelSettings = z.infer<typeof PcModelSettingsSchema>;

export const PC_MODEL_METHODS = {
  "models.list": {
    since: 5,
    params: z.strictObject({}),
    result: z.strictObject({ offer: ModelOfferSchema, settings: PcModelSettingsSchema }),
  },
} as const;
