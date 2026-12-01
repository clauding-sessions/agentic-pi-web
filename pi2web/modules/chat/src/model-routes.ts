// GET /api/models?cwd=&scope=all: the model and reasoning selectors' data
// (models.ts). An open session of the folder answers, else the control process.
import { readQuery, type App, type ServerContext } from "@pi2web/server";
import { z } from "zod";
import { availableModels, buildModelsData, readPiSettings } from "./models.ts";

const ModelsQuery = z.object({ cwd: z.string().max(4096).optional(), scope: z.enum(["all"]).optional() });

export function modelRoutes(app: App, ctx: ServerContext): void {
  app.get("/api/models", async (c) => {
    const { cwd, scope } = readQuery(c, ModelsQuery);
    const proc = (cwd && ctx.processes.sessions().find((p) => p.cwd === cwd)) || (await ctx.processes.control());
    const [models, settings] = await Promise.all([availableModels(proc), readPiSettings(ctx.config.piAgentDir)]);
    c.header("Cache-Control", "no-store");
    return c.json(buildModelsData(models, settings, scope === "all"));
  });
}
