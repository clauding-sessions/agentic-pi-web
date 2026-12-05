// GET /api/models?cwd=&scope=all: the model and reasoning selectors' data.
import { readQuery, type App, type ServerContext } from "@pi2web/server";
import { z } from "zod";
import { selectorModels } from "../services/model-list.ts";

const ModelsQuery = z.object({ cwd: z.string().max(4096).optional(), scope: z.enum(["all"]).optional() });

export function modelRoutes(app: App, ctx: ServerContext): void {
  app.get("/api/models", async (c) => {
    const { cwd, scope } = readQuery(c, ModelsQuery);
    const data = await selectorModels(ctx, cwd, scope === "all");
    c.header("Cache-Control", "no-store");
    return c.json(data);
  });
}
