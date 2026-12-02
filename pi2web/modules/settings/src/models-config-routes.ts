// Settings › Models, the models.json editor:
//   GET/PUT /api/models-config            pi's models.json, read leniently, saved whole (pi-config)
//   GET     /api/models-config/catalog    models.dev presets (?q, provider, baseUrl, limit)
//   POST    /api/models-config/discover   a provider's upstream model list
//   POST    /api/models-config/test       one request to a draft model (model-probe.ts)
// pi reads models.json when it starts: after a save the control process starts
// again; open sessions see the change after /reload.
import { z } from "zod";
import { getAvailableModels } from "@pi2web/pi-rpc";
import { ModelsJsonError, readModelsJson, writeModelsJson } from "@pi2web/pi-config";
import { readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { isRecord } from "@pi2web/shared/is-record";
import { flattenModelsDevCatalog, recommendModelCatalogPreset, searchModelCatalog, type ModelCatalogEntry } from "@pi2web/shared/model-catalog";
import { ContextWindowError, normalizeContextWindowOverrides } from "@pi2web/shared/model-context";
import { buildModelsListUrl, parseDiscoveredModels } from "@pi2web/shared/model-discovery";
import { ImageMaxBytesError, checkImageMaxBytes } from "@pi2web/shared/model-image-limits";
import { ProviderEntryError, checkProviderEntries } from "@pi2web/shared/model-provider-check";
import { ModelId, ProviderName, draftApiKey, probeModel } from "./model-probe.ts";
import { readCapped } from "./http-fetch.ts";

export const MODELS_DEV_URL = "https://models.dev/api.json";
const CATALOG_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;
const CATALOG_MAX_BYTES = 32 * 1024 * 1024;
const DISCOVERY_MAX_BYTES = 8 * 1024 * 1024;

const Provider = z.record(z.string(), z.unknown());
const DraftModel = z.looseObject({ id: ModelId });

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

export function modelsConfigRoutes(app: App, ctx: ServerContext, options: ModelsConfigOptions = {}): void {
  const doFetch = options.fetch ?? fetch;
  const agentDir = ctx.config.piAgentDir;
  let catalog: { entries: ModelCatalogEntry[]; until: number } | undefined;
  let loading: Promise<ModelCatalogEntry[]> | undefined;

  const loadCatalog = async (): Promise<ModelCatalogEntry[]> => {
    if (catalog && catalog.until > Date.now()) return catalog.entries;
    loading ??= (async () => {
      const response = await doFetch(MODELS_DEV_URL, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`models.dev answered HTTP ${response.status}`);
      const entries = flattenModelsDevCatalog(JSON.parse(await readCapped(response, CATALOG_MAX_BYTES)));
      if (entries.length === 0) throw new Error("models.dev sent an empty catalog");
      catalog = { entries, until: Date.now() + CATALOG_TTL_MS };
      return entries;
    })().finally(() => {
      loading = undefined;
    });
    return loading;
  };

  app.get("/api/models-config", async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      return c.json(await readModelsJson(agentDir));
    } catch (error) {
      if (error instanceof ModelsJsonError) return c.json({ error: error.message }, 422);
      throw error;
    }
  });

  app.put("/api/models-config", async (c) => {
    const body = await readJson(c, z.record(z.string(), z.unknown()));
    try {
      const config = normalizeContextWindowOverrides(body);
      checkProviderEntries(config);
      checkImageMaxBytes(config);
      await writeModelsJson(agentDir, config);
    } catch (error) {
      if (error instanceof ContextWindowError || error instanceof ProviderEntryError || error instanceof ImageMaxBytesError) return c.json({ error: error.message }, 400);
      if (error instanceof ModelsJsonError) return c.json({ error: error.message }, 409);
      throw error;
    }
    await ctx.processes.close("control");
    return c.json({ success: true });
  });

  app.get("/api/models-config/catalog", async (c) => {
    const q = readQuery(c, z.object({ q: z.string().max(120).default(""), provider: z.string().max(120).default(""), baseUrl: z.string().max(500).default(""), limit: z.coerce.number().int().min(1).max(100).default(50) }));
    let entries: ModelCatalogEntry[];
    try {
      entries = await loadCatalog();
    } catch (error) {
      ctx.log.warn(`models.dev catalog: ${error instanceof Error ? error.message : "failed"}`);
      return c.json({ error: "The models.dev catalog could not be loaded" }, 502);
    }
    return c.json({
      models: searchModelCatalog(entries, q.q, q.provider, q.limit),
      recommendation: recommendModelCatalogPreset(entries, q.q, q.provider, q.baseUrl),
      source: MODELS_DEV_URL,
    });
  });

  app.post("/api/models-config/discover", async (c) => {
    const { providerName, provider } = await readJson(c, z.object({ providerName: ProviderName, provider: Provider }));
    const configuredBaseUrl = typeof provider.baseUrl === "string" ? provider.baseUrl.trim() : "";
    let api = typeof provider.api === "string" ? provider.api : "";
    let baseUrl = configuredBaseUrl;
    if (!baseUrl || !api) {
      // A built-in provider (or an entry that only lists models) takes pi's endpoint and protocol.
      const known = (await getAvailableModels((await ctx.processes.control()).client)).find((m) => m.provider === providerName);
      if (!baseUrl && typeof known?.baseUrl === "string") baseUrl = known.baseUrl;
      if (!api && typeof known?.api === "string") api = known.api;
    }
    if (!baseUrl) return c.json({ error: "Base URL is required" }, 400);
    api ||= "openai-completions";
    let endpoint: URL;
    try {
      endpoint = buildModelsListUrl(baseUrl, api);
    } catch {
      return c.json({ error: "Base URL is invalid" }, 400);
    }
    if (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") return c.json({ error: "Base URL is invalid" }, 400);
    // pi loads a provider with models only when it names its protocol.
    const apiKey = await draftApiKey(ctx, providerName, { ...provider, api }).catch(() => undefined);
    if (typeof provider.apiKey === "string" && provider.apiKey.trim() && !apiKey) return c.json({ error: `No API key found for "${providerName}"` }, 400);
    let response: Response;
    try {
      // No redirects: the key would follow them, and only `Authorization` is dropped across origins.
      response = await doFetch(endpoint, { headers: listHeaders(api, apiKey, stringRecord(provider.headers)), redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (error) {
      const timeout = error instanceof DOMException && error.name === "TimeoutError";
      return c.json({ error: timeout ? "The provider did not answer in time" : "The provider could not be reached" }, timeout ? 504 : 502);
    }
    let text: string;
    try {
      text = await readCapped(response, DISCOVERY_MAX_BYTES);
    } catch {
      return c.json({ error: "The provider's model list is too large" }, 502);
    }
    if (!response.ok) return c.json({ error: text.slice(0, 500) || `Upstream returned HTTP ${response.status}`, status: response.status }, 502);
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return c.json({ error: "Upstream model list was not valid JSON" }, 502);
    }
    const models = parseDiscoveredModels(payload);
    if (models.length === 0) return c.json({ error: "No models found in the upstream response" }, 502);
    return c.json({ models, endpoint: endpoint.toString() });
  });

  app.post("/api/models-config/test", async (c) => {
    const { providerName, provider, model } = await readJson(c, z.object({ providerName: ProviderName, provider: Provider, model: DraftModel }));
    try {
      return c.json(await probeModel(ctx, providerName, provider, model));
    } catch {
      return c.json({ ok: false, error: "pi could not run the test" });
    }
  });
}
