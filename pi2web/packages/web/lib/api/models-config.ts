// Settings › Models' models.json editor: the file, a provider's upstream model
// list, one model's test call and the models.dev presets.
import type { ModelCatalogRecommendation } from "@pi2web/shared/model-catalog";
import type { DiscoveredModel } from "@pi2web/shared/model-discovery";
import type { ModelEntry, ModelsJson, ProviderEntry } from "../models-settings/models-json";
import { jsonRequest, readAnswer, readJsonOrThrow } from "./http";

export async function readModelsJson(): Promise<ModelsJson> {
  return readJsonOrThrow<ModelsJson>(await fetch("/api/models-config"));
}

export async function saveModelsJson(config: ModelsJson) {
  return readAnswer<{ success: boolean }>(await fetch("/api/models-config", jsonRequest("PUT", config)));
}

/** The provider's upstream model list, asked without the models already listed. */
export async function discoverModels(providerName: string, provider: ProviderEntry) {
  return readAnswer<{ models: DiscoveredModel[]; endpoint: string }>(await fetch("/api/models-config/discover", jsonRequest("POST", { providerName, provider })));
}

/** One test call; `ok` false with the upstream status and latency when it failed. */
export interface ModelTestResult {
  ok?: boolean;
  latencyMs?: number;
  status?: number;
  responseText?: string;
}

export async function testModel(providerName: string, provider: ProviderEntry, model: ModelEntry) {
  return readAnswer<ModelTestResult>(await fetch("/api/models-config/test", jsonRequest("POST", { providerName, provider, model })));
}

/** models.dev's preset for a model id (`q`) of the provider. */
export async function findCatalogPreset(params: URLSearchParams) {
  return readAnswer<{ recommendation: ModelCatalogRecommendation }>(await fetch(`/api/models-config/catalog?${params}`));
}
