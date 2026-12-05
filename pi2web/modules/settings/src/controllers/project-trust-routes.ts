// GET  /api/project-trust?cwd=  the folder's trust and what its `.pi/mcp.json` declares
// POST /api/project-trust       { cwd } trust it and restart the folder's pi processes
// Refusals are `{ error, reason }`, the reasons the dialog translates.
import { z } from "zod";
import { readJson, readQuery, type App } from "@pi2web/server";
import type { ProjectTrust } from "../services/project-trust.ts";

const CwdField = z.string().max(4096);

export function projectTrustRoutes(app: App, trust: ProjectTrust): void {
  app.get("/api/project-trust", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await trust.status(readQuery(c, z.object({ cwd: CwdField.optional() })).cwd));
  });

  app.post("/api/project-trust", async (c) => c.json(await trust.trust((await readJson(c, z.object({ cwd: CwdField }))).cwd)));
}
