// GET /api/models: the model selector's list, the default a new session starts
// with, and each model's reasoning levels. The models are pi's available ones
// (`get_available_models`, which includes only providers with credentials);
// the scope and the defaults come from pi's settings, read the way pi reads
// them. The shape is Pi Web's (lib/models-cache.ts `ModelsData`).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SessionProcess } from "@pi2web/server";
import { resolveModelScope, supportedThinkingLevels, THINKING_LEVELS, type PiModel, type ScopedModel } from "./model-scope.ts";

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

/** pi's global settings; none when the file is missing or broken (pi then runs on defaults too). */
export async function readPiSettings(agentDir: string): Promise<PiSettings> {
  try {
    const parsed = JSON.parse((await readFile(join(agentDir, "settings.json"), "utf8")).replace(/^\uFEFF/, "") || "{}") as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as PiSettings) : {};
  } catch {
    return {};
  }
}

const str = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const level = (value: unknown) => (typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value) ? value : undefined);

/** A glob left over after its models were removed is noise while other entries still match. */
function keepWarning(code: string, pattern: string, anyScoped: boolean): boolean {
  if (code !== "no-match" || !anyScoped || !/[*?[]/.test(pattern)) return true;
  const colon = pattern.lastIndexOf(":");
  return colon >= 0 && !level(pattern.slice(colon + 1));
}

/** The selector's data from pi's available models and its settings. */
export function buildModelsData(available: PiModel[], settings: PiSettings, scopeAll: boolean): ModelsData {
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
    data.modelList.push({ id: m.id, name, provider: m.provider, providerName: m.provider, ...(m.input ? { input: m.input } : {}) });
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
  const data = (await proc.client.request({ type: "get_available_models" })) as { models?: unknown } | null;
  return Array.isArray(data?.models)
    ? (data.models as unknown[]).filter((m): m is PiModel => {
        const { id, provider } = (m ?? {}) as { id?: unknown; provider?: unknown };
        return typeof id === "string" && typeof provider === "string";
      })
    : [];
}
