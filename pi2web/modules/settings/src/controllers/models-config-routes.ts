// Settings › Models, the models.json editor:
//   GET/PUT /api/models-config            pi's models.json, read leniently, saved whole
//   GET     /api/models-config/catalog    models.dev presets (?q, provider, baseUrl, limit)
//   POST    /api/models-config/discover   a provider's upstream model list
//   POST    /api/models-config/test       one request to a draft model
import { z } from "zod";
import { readJson, readQuery, type App } from "@pi2web/server";
import { ModelId, ProviderName } from "../services/model-probe.ts";
import type { ModelsConfigService } from "../services/models-config-service.ts";

const Provider = z.record(z.string(), z.unknown());
const DraftModel = z.looseObject({ id: ModelId });
const CatalogQuery = z.object({
  q: z.string().max(120).default(""),
  provider: z.string().max(120).default(""),
  baseUrl: z.string().max(500).default(""),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export function modelsConfigRoutes(app: App, modelsConfig: ModelsConfigService): void {
  app.get("/api/models-config", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await modelsConfig.read());
  });

  app.put("/api/models-config", async (c) => {
    await modelsConfig.save(await readJson(c, z.record(z.string(), z.unknown())));
    return c.json({ success: true });
  });

  app.get("/api/models-config/catalog", async (c) => c.json(await modelsConfig.catalog(readQuery(c, CatalogQuery))));

  app.post("/api/models-config/discover", async (c) => {
    const { providerName, provider } = await readJson(c, z.object({ providerName: ProviderName, provider: Provider }));
    return c.json(await modelsConfig.discover(providerName, provider));
  });

  app.post("/api/models-config/test", async (c) => {
    const { providerName, provider, model } = await readJson(c, z.object({ providerName: ProviderName, provider: Provider, model: DraftModel }));
    return c.json(await modelsConfig.test(providerName, provider, model));
  });
}
