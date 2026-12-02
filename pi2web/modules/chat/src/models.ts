// GET /api/models: the model selector's list, the default a new session starts
// with, and each model's reasoning levels. The models are pi's available ones
// (`get_available_models`, which includes only providers with credentials);
// the scope and the defaults come from pi's settings, read the way pi reads
// them. The shape is Pi Web's (lib/models-cache.ts `ModelsData`).
import { getAvailableModels } from "@pi2web/pi-rpc";
import type { SessionProcess } from "@pi2web/server";
import { resolveModelScope, supportedThinkingLevels, THINKING_LEVELS, type PiModel, type ScopedModel } from "@pi2web/pi-config";

export interface ModelsData {
  models: Record<string, string>;
  modelList: { id: string; name: string; provider: string; providerName: string; input?: string[] }[];
  defaultModel: { provider: string; modelId: string } | null;
  defaultThinkingLevel: string | null;
  savedDefaultThinkingLevel: string | null;
  thinkingLevels: Record<string, string[]>;
  thinkingLevelMaps: Record<string, Record<string, string | null>>;
  thinkingLevelPins: Record<string, string>;
  modelScopeWarnings?: string[];
  isScoped: boolean;
  modelError?: string;
}

export interface PiSettings {
  enabledModels?: unknown;
  defaultProvider?: unknown;
  defaultModel?: unknown;
  defaultThinkingLevel?: unknown;
  modelThinkingLevels?: unknown;
}

const str = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const level = (value: unknown) => (typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value) ? value : undefined);

/** A glob left over after its models were removed is noise while other entries still match. */
function keepWarning(code: string, pattern: string, anyScoped: boolean): boolean {
  if (code !== "no-match" || !anyScoped || !/[*?[]/.test(pattern)) return true;
  const colon = pattern.lastIndexOf(":");
  return colon >= 0 && !level(pattern.slice(colon + 1));
}

/**
 * The selector's data from pi's available models and its settings (global, and
 * a trusted project's over them). `providerNames` are models.json's `name`s;
 * pi's own display names for built-in providers are not reachable over RPC.
 */
export function buildModelsData(available: PiModel[], settings: PiSettings, scopeAll: boolean, providerNames: ReadonlyMap<string, string> = new Map()): ModelsData {
  const patterns = Array.isArray(settings.enabledModels)
    ? settings.enabledModels.filter((p): p is string => typeof p === "string").map((p) => p.trim()).filter(Boolean)
    : [];
  let scoped: ScopedModel[] = [];
  let warnings: string[] = [];
  if (!scopeAll && patterns.length > 0) {
    const { scopedModels, diagnostics } = resolveModelScope(patterns, available);
    scoped = scopedModels;
    warnings = diagnostics.filter((d) => keepWarning(d.code, d.pattern, scoped.length > 0)).map((d) => d.message);
  }
  // A scope keeps its order; the full list is sorted by provider only, as pi's /model.
  const visible = scoped.length > 0 ? scoped.map((s) => s.model) : [...available].sort((a, b) => a.provider.localeCompare(b.provider));

  const data: ModelsData = {
    models: {},
    modelList: [],
    defaultModel: null,
    defaultThinkingLevel: null,
    savedDefaultThinkingLevel: level(settings.defaultThinkingLevel) ?? null,
    thinkingLevels: {},
    thinkingLevelMaps: {},
    thinkingLevelPins: {},
    isScoped: scoped.length > 0,
    ...(warnings.length > 0 ? { modelScopeWarnings: warnings } : {}),
  };
  for (const s of scoped) if (s.thinkingLevel) data.thinkingLevelPins[`${s.model.provider}/${s.model.id}`] = s.thinkingLevel;
  for (const m of visible) {
    const key = `${m.provider}:${m.id}`;
    const name = m.name ?? m.id;
    data.models[key] = name;
    data.modelList.push({ id: m.id, name, provider: m.provider, providerName: providerNames.get(m.provider) ?? m.provider, ...(m.input ? { input: m.input } : {}) });
    data.thinkingLevels[key] = supportedThinkingLevels(m);
    if (m.thinkingLevelMap) data.thinkingLevelMaps[key] = m.thinkingLevelMap;
  }

  // pi's start: the saved default when in scope, else the scope's first model.
  const provider = str(settings.defaultProvider);
  const modelId = str(settings.defaultModel);
  const isDefault = (m: PiModel) => m.provider === provider && m.id === modelId;
  const start: ScopedModel | undefined = scoped.length > 0 ? (scoped.find((s) => isDefault(s.model)) ?? scoped[0]) : (() => {
    const model = visible.find(isDefault);
    return model ? { model } : undefined;
  })();
  if (start) {
    data.defaultModel = { provider: start.model.provider, modelId: start.model.id };
    const perModel = settings.modelThinkingLevels as Record<string, unknown> | undefined;
    data.defaultThinkingLevel =
      start.thinkingLevel ?? level(perModel?.[`${start.model.provider}/${start.model.id}`]) ?? data.savedDefaultThinkingLevel;
  } else data.defaultThinkingLevel = data.savedDefaultThinkingLevel;
  return data;
}

/** Asks pi for its available models. */
export async function availableModels(proc: SessionProcess): Promise<PiModel[]> {
  return getAvailableModels(proc.client);
}
