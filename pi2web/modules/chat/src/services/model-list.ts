// GET /api/models: the model selector's list, the default a new session starts
// with, and each model's reasoning levels. The models are pi's available ones
// (`get_available_models`, which includes only providers with credentials);
// the scope and the defaults come from pi's settings, read the way pi reads
// them. The shape is Pi Web's (lib/models-cache.ts `ModelsData`).
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { TO_BRIDGE } from "@pi2web/bridge";
import { getAvailableModels } from "@pi2web/pi-rpc";
import { ServiceError, type ServerContext, type SessionProcess } from "@pi2web/server";
import {
  ModelsJsonError,
  THINKING_LEVELS,
  TrustStore,
  globalSettingsPath,
  mergeSettings,
  projectSettingsPath,
  providerNamesFrom,
  readModelsJson,
  readSettingsLenient,
  resolveModelScope,
  supportedThinkingLevels,
  type PiModel,
  type ScopedModel,
} from "@pi2web/pi-config";
import { cwdMissingBody } from "@pi2web/shared/missing-cwd";
import { isRemotePath } from "@pi2web/shared/remote-ids";
import { z } from "zod";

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

const NAMES_TIMEOUT_MS = 5_000;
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
 * a trusted project's over them). `providerNames` are pi's display names
 * (models.json's `name`, a built-in provider's own).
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

/**
 * The model and reasoning selectors' data for `cwd`. An open session of the
 * folder answers, else the control process. Settings: pi's global file, and
 * the folder's own when pi trusts the folder; a models.json pi cannot read is
 * named in `modelError`, as pi reports it.
 */
export async function selectorModels(ctx: ServerContext, cwd: string | undefined, all: boolean): Promise<ModelsData> {
  // A session whose folder is gone (pi will not open it): the composer names the folder and offers a fork.
  // A remote PC's folder is never looked up here (T12.4): its session's pi, or the PC, lists the PC's models.
  const local = cwd !== undefined && isAbsolute(cwd) && !isRemotePath(cwd);
  if (local && !(await stat(cwd).then((s) => s.isDirectory(), () => false))) {
    const { error, ...details } = cwdMissingBody(cwd);
    throw new ServiceError("invalid", error, details);
  }
  const open = cwd ? ctx.processes.sessions().find((p) => p.cwd === cwd) : undefined;
  // A new session on a remote PC: the models it will have there, with the PC's scope and start (T12.4/7).
  if (!open && cwd && isRemotePath(cwd)) {
    const pc = await ctx.remote?.models(cwd).catch(() => undefined);
    if (pc) return buildModelsData(pc.models, pc.settings, all);
  }
  const proc = open ?? (await ctx.processes.control());
  const agentDir = ctx.config.piAgentDir;
  const trusted = local ? await new TrustStore(agentDir).status(cwd, ctx.config.home).then((s) => s.trusted, () => false) : false;
  const [models, global, project, modelsJson] = await Promise.all([
    availableModels(proc),
    readSettingsLenient(globalSettingsPath(agentDir)),
    trusted && cwd ? readSettingsLenient(projectSettingsPath(cwd)) : {},
    readModelsJson(agentDir).then((data) => ({ data }), (error: unknown) => ({ error })),
  ]);
  const providerNames = await displayNames(proc, models, "data" in modelsJson ? providerNamesFrom(modelsJson.data) : new Map<string, string>());
  const data = buildModelsData(models, mergeSettings(global, project), all, providerNames);
  if ("error" in modelsJson) data.modelError = modelsJson.error instanceof ModelsJsonError ? modelsJson.error.message : "models.json cannot be read";
  return data;
}

const NamesAnswer = z.object({ names: z.record(z.string(), z.string().max(200)) });

/** pi's display names of the providers through the process's bridge; models.json's names while it does not answer. */
async function displayNames(proc: SessionProcess, models: readonly PiModel[], fallback: ReadonlyMap<string, string>): Promise<ReadonlyMap<string, string>> {
  const ids = [...new Set(models.map((m) => m.provider))].slice(0, 500);
  if (!proc.bridge?.connected || ids.length === 0) return fallback;
  const answer = await proc.bridge.request(TO_BRIDGE.providerNames, { ids }, NamesAnswer, NAMES_TIMEOUT_MS).catch(() => undefined);
  return answer ? new Map([...fallback, ...Object.entries(answer.names)]) : fallback;
}
