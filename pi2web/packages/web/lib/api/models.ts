// The model list and the default model: GET /api/models, PUT /api/models/default.
import type { EnabledModelsView } from "../enabled-models";
import type { ModelsData } from "../models-cache";
import { ApiError, ensureOk, errorText, jsonRequest, readAnswer, readJsonOrThrow, readOkJson } from "./http";

export type ModelEntry = { id: string; name: string; provider: string; providerName: string };
export type SelectedModel = { provider: string; modelId: string };

/** GET /api/models: the models of the folder's scope (or `scope=all`), their reasoning levels and the defaults. */
export interface ModelsResponse {
  models: Record<string, string>;
  modelList?: ModelEntry[];
  defaultModel?: SelectedModel | null;
  defaultThinkingLevel?: string | null;
  savedDefaultThinkingLevel?: string | null;
  thinkingLevels?: Record<string, string[]>;
  thinkingLevelMaps?: Record<string, Record<string, string | null>>;
  thinkingLevelPins?: Record<string, string>;
  modelError?: string;
  modelScopeWarnings?: string[];
  isScoped?: boolean;
}

const modelsUrl = (cwd: string, all: boolean) => {
  const folder = cwd ? `cwd=${encodeURIComponent(cwd)}` : "";
  if (all) return `/api/models?scope=all${folder ? `&${folder}` : ""}`;
  return folder ? `/api/models?${folder}` : "/api/models";
};

/** A refusal says the route's reason, or that the list did not load. */
async function readModelsAnswer(res: Response): Promise<ModelsResponse> {
  try {
    return await readOkJson<ModelsResponse>(res);
  } catch (error) {
    if (error instanceof ApiError && !errorText(error.body)) throw new ApiError(error.status, `Failed to load models (HTTP ${error.status})`, error.body);
    throw error;
  }
}

/** The models of the folder's scope (`cwd` empty: the global one). */
export async function readModels(cwd: string, signal?: AbortSignal): Promise<ModelsResponse> {
  return readModelsAnswer(await fetch(modelsUrl(cwd, false), signal ? { signal } : undefined));
}

/** Every model, also those outside the scope. */
export async function readAllModels(cwd: string): Promise<ModelsResponse> {
  return readModelsAnswer(await fetch(modelsUrl(cwd, true)));
}

/** Saves the default model or reasoning level for new sessions (the folder's project settings when `cwd` is given). */
export async function saveDefaultModel(cwd: string | undefined, edit: SelectedModel | { thinkingLevel: string }): Promise<void> {
  await ensureOk(await fetch("/api/models/default", jsonRequest("PUT", { ...(cwd ? { cwd } : {}), ...edit })));
}

/** The enabledModels switches of Settings › Models, for the folder's scope. */
export async function readEnabledModels(cwd: string | null | undefined, signal: AbortSignal): Promise<EnabledModelsView> {
  return readJsonOrThrow<EnabledModelsView>(await fetch(`/api/models/enabled${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`, { signal }));
}

/** One change to the switches; a refusal names a `reason` the panel translates. */
export async function changeEnabledModels(cwd: string | null | undefined, body: object) {
  return readAnswer<EnabledModelsView & { reason: string }>(await fetch("/api/models/enabled", jsonRequest("PUT", { ...body, ...(cwd ? { cwd } : {}) })));
}

/** Reads the provider's catalog from pi.dev again. */
export interface CatalogRefresh {
  completed?: boolean;
  changed?: boolean;
  reason?: "offline" | "runtime";
  error?: string;
}

export async function refreshModelCatalog(provider: string): Promise<CatalogRefresh> {
  return readJsonOrThrow<CatalogRefresh>(await fetch("/api/models/refresh", jsonRequest("POST", { provider })));
}

/** The models a picker in Settings offers for the folder; a load that failed in the server comes as `modelError`. */
export async function readModelChoices(cwd: string, signal?: AbortSignal): Promise<Partial<ModelsData>> {
  return readJsonOrThrow<Partial<ModelsData>>(await fetch(`/api/models?cwd=${encodeURIComponent(cwd)}`, signal ? { signal } : undefined));
}
