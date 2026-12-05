// The sidebar's Fork: POST /api/sessions/:id/fork { side?, name?, cwd? }.
import { fail, readJson, type App } from "@pi2web/server";
import { z } from "zod";
import { SessionIdSchema } from "../models/schemas.ts";
import type { SessionForkService } from "../services/session-fork.ts";

const ForkBody = z.object({
  side: z.boolean().optional(),
  name: z.string().max(1000).optional(),
  cwd: z.string().max(4096).optional(),
});

export function forkRoutes(app: App, forks: SessionForkService): void {
  app.post("/api/sessions/:id/fork", async (c) => {
    const id = SessionIdSchema.safeParse(c.req.param("id"));
    if (!id.success) fail(400, "Invalid session id");
    const body = await readJson(c, ForkBody);
    c.header("Cache-Control", "no-store");
    return c.json(await forks.fork(id.data, body));
  });
}
