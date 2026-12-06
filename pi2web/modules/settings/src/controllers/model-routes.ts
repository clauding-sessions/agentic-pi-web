// Settings › Models, the model switches and the defaults:
//   GET/PUT /api/models/enabled   the `enabledModels` switches
//   PUT     /api/models/default   the model / reasoning level new sessions start with (pi's Ctrl+S)
//   POST    /api/models/refresh   { provider? } pi's remote catalogs, fetched now (all, or the provider's)
// The folder passes the same check as every settings request (checkedCwd).
import { z } from "zod";
import { checkedCwd, type FileScope } from "@pi2web/files";
import { readJson, readQuery, type App } from "@pi2web/server";
import { DefaultEdit, EnabledEdit, OptionalCwd, ProviderId } from "../models/schemas.ts";
import type { ModelSettingsService } from "../services/model-settings-service.ts";

const RefreshBody = z.object({ provider: ProviderId.optional() });

export function modelRoutes(app: App, models: ModelSettingsService, scope: FileScope): void {
  app.get("/api/models/enabled", async (c) => {
    const cwd = await checkedCwd(scope, readQuery(c, z.object({ cwd: OptionalCwd })).cwd);
    c.header("Cache-Control", "no-store");
    return c.json(await models.enabled(cwd));
  });

  app.put("/api/models/enabled", async (c) => {
    const body = await readJson(c, EnabledEdit);
    return c.json(await models.editEnabled(await checkedCwd(scope, body.cwd), body));
  });

  app.put("/api/models/default", async (c) => {
    const body = await readJson(c, DefaultEdit);
    return c.json(await models.setDefault(await checkedCwd(scope, body.cwd), body));
  });

  app.post("/api/models/refresh", async (c) => {
    // `{}` means every provider.
    return c.json(await models.refresh((await readJson(c, RefreshBody)).provider));
  });
}
