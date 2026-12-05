// Settings › Models, the models.json editor: pi's models.json read
// leniently and saved whole (pi-config), the models.dev presets, a
// provider's upstream model list, one request to a draft model
// (model-probe.ts). pi reads models.json when it starts: after a save the
// control process starts again; open sessions see the change after /reload.
import { getAvailableModels } from "@pi2web/pi-rpc";
import { ModelsJsonError, readModelsJson, writeModelsJson } from "@pi2web/pi-config";
import { ServiceError, type ServerContext } from "@pi2web/server";
import { isRecord } from "@pi2web/shared/is-record";
import { flattenModelsDevCatalog, searchModelCatalog, type ModelCatalogEntry } from "@pi2web/shared/model-catalog";
import { recommendModelCatalogPreset } from "@pi2web/shared/model-catalog-recommend";
import { ContextWindowError, normalizeContextWindowOverrides } from "@pi2web/shared/model-context";
import { buildModelsListUrl, parseDiscoveredModels } from "@pi2web/shared/model-discovery";
import { ImageMaxBytesError, checkImageMaxBytes } from "@pi2web/shared/model-image-limits";
import { ProviderEntryError, checkProviderEntries } from "@pi2web/shared/model-provider-check";
import { readCapped } from "./http-fetch.ts";
import { draftApiKey, probeModel } from "./model-probe.ts";

export const MODELS_DEV_URL = "https://models.dev/api.json";
const CATALOG_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;
const CATALOG_MAX_BYTES = 32 * 1024 * 1024;
const DISCOVERY_MAX_BYTES = 8 * 1024 * 1024;

export interface ModelsConfigOptions {
  /** Outgoing requests (models.dev, a provider's model list); tests answer them. */
  fetch?: typeof fetch;
}

/** Headers for a provider's model list, by its API protocol (Pi Web's discover route). */
function listHeaders(api: string, apiKey: string | undefined, configured: Record<string, string>): Headers {
  const headers = new Headers(configured);
  if (!headers.has("accept")) headers.set("Accept", "application/json");
  if (!apiKey) return headers;
  if (api === "anthropic-messages") {
    if (!headers.has("x-api-key")) headers.set("x-api-key", apiKey);
    if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01");
  } else if (api === "google-generative-ai") {
    if (!headers.has("x-goog-api-key")) headers.set("x-goog-api-key", apiKey);
  } else if (!headers.has("authorization")) headers.set("Authorization", `Bearer ${apiKey}`);
  return headers;
}

const stringRecord = (value: unknown): Record<string, string> =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string")) : {};

export class ModelsConfigService {
  readonly #ctx: ServerContext;
  readonly #fetch: typeof fetch;
  #catalog: { entries: ModelCatalogEntry[]; until: number } | undefined;
  #loading: Promise<ModelCatalogEntry[]> | undefined;

  constructor(ctx: ServerContext, options: ModelsConfigOptions = {}) {
    this.#ctx = ctx;
    this.#fetch = options.fetch ?? fetch;
  }

  async read() {
    try {
      return await readModelsJson(this.#ctx.config.piAgentDir);
    } catch (error) {
      if (error instanceof ModelsJsonError) throw new ServiceError("unprocessable", error.message);
      throw error;
    }
  }

  /** Checks and saves the whole file; the control process starts again to read it. */
  async save(config: Record<string, unknown>): Promise<void> {
    try {
      const normalized = normalizeContextWindowOverrides(config);
      checkProviderEntries(normalized);
      checkImageMaxBytes(normalized);
      await writeModelsJson(this.#ctx.config.piAgentDir, normalized);
    } catch (error) {
      if (error instanceof ContextWindowError || error instanceof ProviderEntryError || error instanceof ImageMaxBytesError) throw new ServiceError("invalid", error.message);
      if (error instanceof ModelsJsonError) throw new ServiceError("conflict", error.message);
      throw error;
    }
    await this.#ctx.processes.close("control");
  }

  /** models.dev presets matching the search, and the one recommended for the provider and base URL. */
  async catalog(query: { q: string; provider: string; baseUrl: string; limit: number }) {
    let entries: ModelCatalogEntry[];
    try {
      entries = await this.#loadCatalog();
    } catch (error) {
      this.#ctx.log.warn(`models.dev catalog: ${error instanceof Error ? error.message : "failed"}`);
      throw new ServiceError("upstream", "The models.dev catalog could not be loaded");
    }
    return {
      models: searchModelCatalog(entries, query.q, query.provider, query.limit),
      recommendation: recommendModelCatalogPreset(entries, query.q, query.provider, query.baseUrl),
      source: MODELS_DEV_URL,
    };
  }

  /** The provider's upstream model list, asked with the draft's endpoint, protocol and key (pi's, for a built-in provider). */
  async discover(providerName: string, provider: Record<string, unknown>) {
    const configuredBaseUrl = typeof provider.baseUrl === "string" ? provider.baseUrl.trim() : "";
    let api = typeof provider.api === "string" ? provider.api : "";
    let baseUrl = configuredBaseUrl;
    if (!baseUrl || !api) {
      // A built-in provider (or an entry that only lists models) takes pi's endpoint and protocol.
      const known = (await getAvailableModels((await this.#ctx.processes.control()).client)).find((m) => m.provider === providerName);
      if (!baseUrl && typeof known?.baseUrl === "string") baseUrl = known.baseUrl;
      if (!api && typeof known?.api === "string") api = known.api;
    }
    if (!baseUrl) throw new ServiceError("invalid", "Base URL is required");
    api ||= "openai-completions";
    let endpoint: URL;
    try {
      endpoint = buildModelsListUrl(baseUrl, api);
    } catch {
      throw new ServiceError("invalid", "Base URL is invalid");
    }
    if (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") throw new ServiceError("invalid", "Base URL is invalid");
    // pi loads a provider with models only when it names its protocol.
    const apiKey = await draftApiKey(this.#ctx, providerName, { ...provider, api }).catch(() => undefined);
    if (typeof provider.apiKey === "string" && provider.apiKey.trim() && !apiKey) throw new ServiceError("invalid", `No API key found for "${providerName}"`);
    let response: Response;
    try {
      // No redirects: the key would follow them, and only `Authorization` is dropped across origins.
      response = await this.#fetch(endpoint, { headers: listHeaders(api, apiKey, stringRecord(provider.headers)), redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") throw new ServiceError("timeout", "The provider did not answer in time");
      throw new ServiceError("upstream", "The provider could not be reached");
    }
    let text: string;
    try {
      text = await readCapped(response, DISCOVERY_MAX_BYTES);
    } catch {
      throw new ServiceError("upstream", "The provider's model list is too large");
    }
    if (!response.ok) throw new ServiceError("upstream", text.slice(0, 500) || `Upstream returned HTTP ${response.status}`, { status: response.status });
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ServiceError("upstream", "Upstream model list was not valid JSON");
    }
    const models = parseDiscoveredModels(payload);
    if (models.length === 0) throw new ServiceError("upstream", "No models found in the upstream response");
    return { models, endpoint: endpoint.toString() };
  }

  /** One request to the draft model; a probe pi could not run says so. */
  async test(providerName: string, provider: Record<string, unknown>, model: { id: string } & Record<string, unknown>) {
    try {
      return await probeModel(this.#ctx, providerName, provider, model);
    } catch {
      return { ok: false, error: "pi could not run the test" };
    }
  }

  async #loadCatalog(): Promise<ModelCatalogEntry[]> {
    if (this.#catalog && this.#catalog.until > Date.now()) return this.#catalog.entries;
    this.#loading ??= (async () => {
      const response = await this.#fetch(MODELS_DEV_URL, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`models.dev answered HTTP ${response.status}`);
      const entries = flattenModelsDevCatalog(JSON.parse(await readCapped(response, CATALOG_MAX_BYTES)));
      if (entries.length === 0) throw new Error("models.dev sent an empty catalog");
      this.#catalog = { entries, until: Date.now() + CATALOG_TTL_MS };
      return entries;
    })().finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }
}
