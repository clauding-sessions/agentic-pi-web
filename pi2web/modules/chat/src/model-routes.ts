// GET /api/models?cwd=&scope=all: the model and reasoning selectors' data
// (models.ts). An open session of the folder answers, else the control process.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { readQuery, type App, type ServerContext } from "@pi2web/server";
import { cwdMissingBody } from "@pi2web/shared/missing-cwd";
import { z } from "zod";
import { availableModels, buildModelsData, readPiSettings } from "./models.ts";

const ModelsQuery = z.object({ cwd: z.string().max(4096).optional(), scope: z.enum(["all"]).optional() });

export function modelRoutes(app: App, ctx: ServerContext): void {
  app.get("/api/models", async (c) => {
    const { cwd, scope } = readQuery(c, ModelsQuery);
    // A session whose folder is gone (pi will not open it): the composer names the folder and offers a fork.
    if (cwd && isAbsolute(cwd) && !(await stat(cwd).then((s) => s.isDirectory(), () => false))) return c.json(cwdMissingBody(cwd), 400);
    const proc = (cwd && ctx.processes.sessions().find((p) => p.cwd === cwd)) || (await ctx.processes.control());
    const [models, settings] = await Promise.all([availableModels(proc), readPiSettings(ctx.config.piAgentDir)]);
    c.header("Cache-Control", "no-store");
    return c.json(buildModelsData(models, settings, scope === "all"));
  });
}
