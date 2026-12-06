// The sidebar's Fork: POST /api/sessions/:id/fork { side?, name?, cwd? }.
import { readJson, type App } from "@pi2web/server";
import { z } from "zod";
import type { SessionForkService } from "../services/session-fork.ts";
import { sessionIdOf } from "./session-id.ts";

const ForkBody = z.object({
  side: z.boolean().optional(),
  name: z.string().max(1000).optional(),
  cwd: z.string().max(4096).optional(),
});

export function forkRoutes(app: App, forks: SessionForkService): void {
  app.post("/api/sessions/:id/fork", async (c) => {
    const id = sessionIdOf(c.req.param("id"));
    const body = await readJson(c, ForkBody);
    c.header("Cache-Control", "no-store");
    return c.json(await forks.fork(id, body));
  });
}
