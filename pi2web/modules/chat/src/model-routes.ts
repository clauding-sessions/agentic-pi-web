// GET /api/models?cwd=&scope=all: the model and reasoning selectors' data
// (models.ts). An open session of the folder answers, else the control process.
// Settings: pi's global file, and the folder's own when pi trusts the folder;
// a models.json pi cannot read is named in `modelError`, as pi reports it.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { readQuery, type App, type ServerContext } from "@pi2web/server";
import { cwdMissingBody } from "@pi2web/shared/missing-cwd";
import { isRemotePath } from "@pi2web/shared/remote-ids";
import { z } from "zod";
import { ModelsJsonError, TrustStore, globalSettingsPath, mergeSettings, projectSettingsPath, providerNamesFrom, readModelsJson, readSettingsLenient } from "@pi2web/pi-config";
import { availableModels, buildModelsData } from "./models.ts";

const ModelsQuery = z.object({ cwd: z.string().max(4096).optional(), scope: z.enum(["all"]).optional() });

export function modelRoutes(app: App, ctx: ServerContext): void {
  app.get("/api/models", async (c) => {
    const { cwd, scope } = readQuery(c, ModelsQuery);
    // A session whose folder is gone (pi will not open it): the composer names the folder and offers a fork.
    // A remote PC's folder is never looked up here (T12.4): its session's pi lists the PC's models.
    if (cwd && !isRemotePath(cwd) && isAbsolute(cwd) && !(await stat(cwd).then((s) => s.isDirectory(), () => false))) return c.json(cwdMissingBody(cwd), 400);
    const proc = (cwd && ctx.processes.sessions().find((p) => p.cwd === cwd)) || (await ctx.processes.control());
    const agentDir = ctx.config.piAgentDir;
    const trusted = cwd && isAbsolute(cwd) && !isRemotePath(cwd) ? await new TrustStore(agentDir).status(cwd, ctx.config.home).then((s) => s.trusted, () => false) : false;
    const [models, global, project, modelsJson] = await Promise.all([
      availableModels(proc),
      readSettingsLenient(globalSettingsPath(agentDir)),
      trusted && cwd ? readSettingsLenient(projectSettingsPath(cwd)) : {},
      readModelsJson(agentDir).then((data) => ({ data }), (error: unknown) => ({ error })),
    ]);
    const providerNames = "data" in modelsJson ? providerNamesFrom(modelsJson.data) : new Map<string, string>();
    const data = buildModelsData(models, mergeSettings(global, project), scope === "all", providerNames);
    if ("error" in modelsJson) data.modelError = modelsJson.error instanceof ModelsJsonError ? modelsJson.error.message : "models.json cannot be read";
    c.header("Cache-Control", "no-store");
    return c.json(data);
  });
}
