// Settings › General:
//   GET/PUT /api/http-proxy         pi's `httpProxy` (pi applies it to its own HTTP clients)
//   GET/PUT /api/notices            pi's `notices.*`
//   GET/PUT /api/tools/settings     `defaultTools` (built-in tools, Code mode), `codemode.mode`, `codemode.inlineBudget`
//   GET/PUT /api/subagents/settings the built-in subagents switch and their limit (<agent dir>/agents/settings.json)
//   GET     /api/app-update         Pi2Web's own published version (B4)
import { z } from "zod";
import { NOTICE_KEYS } from "@pi2web/pi-config";
import { readJson, type App } from "@pi2web/server";
import { type GeneralSettings } from "../services/general-settings.ts";
import { MAX_SUBAGENT_MAX_CONCURRENT } from "@pi2web/pi-config";

const SubagentsBody = z
  .object({ enabled: z.boolean().optional(), maxConcurrent: z.number().int().min(1).max(MAX_SUBAGENT_MAX_CONCURRENT).optional() })
  .refine((b) => b.enabled !== undefined || b.maxConcurrent !== undefined, "enabled or maxConcurrent is required");

export function generalRoutes(app: App, general: GeneralSettings): void {
  app.get("/api/http-proxy", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await general.httpProxy());
  });
  app.put("/api/http-proxy", async (c) => {
    const body = await readJson(c, z.object({ enabled: z.boolean(), httpProxy: z.string().max(2048).nullish() }));
    const answer = await general.setHttpProxy(body.enabled, body.httpProxy);
    c.header("Cache-Control", "no-store");
    return c.json(answer);
  });

  app.get("/api/notices", async (c) => c.json({ notices: await general.notices() }));
  app.put("/api/notices", async (c) => {
    const body = await readJson(c, z.object({ key: z.enum(NOTICE_KEYS), shown: z.boolean() }));
    return c.json({ notices: await general.setNotice(body.key, body.shown) });
  });

  app.get("/api/tools/settings", async (c) => c.json(await general.tools()));
  app.put("/api/tools/settings", async (c) => c.json(await general.setTools(await readJson(c, z.record(z.string(), z.unknown())))));

  app.get("/api/subagents/settings", async (c) => c.json(await general.subagents()));
  app.put("/api/subagents/settings", async (c) => c.json(await general.setSubagents(await readJson(c, SubagentsBody))));

  app.get("/api/app-update", async (c) => c.json(await general.appUpdate()));
}
