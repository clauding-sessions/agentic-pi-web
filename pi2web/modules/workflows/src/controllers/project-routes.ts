// Project folders whose .pi/workflows the list reads (01 §1, 12 §4):
//   GET    /api/workflows/projects   the folders with trust and counts
//   POST   /api/workflows/projects   { cwd, trust? } add (trust: record the decision)
//   DELETE /api/workflows/projects   { cwd } forget (the files stay)
import { readJson, type App } from "@pi2web/server";
import { ForgetProjectBody, ProjectBody } from "../models/schemas.ts";
import type { ProjectFolders } from "../services/project-folders.ts";
import { handled } from "./http.ts";

export function projectRoutes(app: App, projects: ProjectFolders): void {
  app.get(
    "/api/workflows/projects",
    handled((c) => c.json({ projects: projects.list() })),
  );

  app.post(
    "/api/workflows/projects",
    handled(async (c) => {
      const body = await readJson(c, ProjectBody);
      return c.json({ projects: await projects.add(body.cwd, body.trust === true) });
    }),
  );

  app.delete(
    "/api/workflows/projects",
    handled(async (c) => c.json({ projects: projects.forget((await readJson(c, ForgetProjectBody)).cwd) })),
  );
}
