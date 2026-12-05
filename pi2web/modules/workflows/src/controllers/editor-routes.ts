// What the editor asks while a workflow is open:
//   GET  /api/workflows/node-types          the node catalog with parameter schemas
//   POST /api/workflows/node-options        { method, nodeType, parameters, cwd? } dynamic parameter options
//   GET  /api/workflows/agents              ?cwd= enabled agent profiles | POST { scope, cwd?, profile } save one
//   POST /api/workflows/validate            { workflow, forActivation? } issues, plus computed ports
//   POST /api/workflows/expression/preview  { workflow, nodeName, expression, itemIndex?, runData? }
import { readJson, readQuery, type App } from "@pi2web/server";
import { AgentsQuery, NodeOptionsBody, PreviewBody, SaveProfileBody, ValidateBody } from "../models/schemas.ts";
import type { EditorSupport } from "../services/editor-support.ts";
import { handled } from "./http.ts";

export function editorRoutes(app: App, editor: EditorSupport): void {
  app.get(
    "/api/workflows/node-types",
    handled((c) => {
      c.header("Cache-Control", "no-cache");
      return c.json(editor.nodeTypes());
    }),
  );

  app.post(
    "/api/workflows/node-options",
    handled(async (c) => {
      const body = await readJson(c, NodeOptionsBody);
      return c.json({ options: await editor.nodeOptions(body.method, body.cwd) });
    }),
  );

  app.get(
    "/api/workflows/agents",
    handled(async (c) => c.json({ profiles: await editor.agents(readQuery(c, AgentsQuery).cwd) })),
  );

  app.post(
    "/api/workflows/agents",
    handled(async (c) => c.json({ profile: await editor.saveAgentProfile(await readJson(c, SaveProfileBody)) }, 201)),
  );

  app.post(
    "/api/workflows/validate",
    handled(async (c) => {
      const body = await readJson(c, ValidateBody);
      return c.json(editor.validate(body.workflow, body.forActivation === true));
    }),
  );

  app.post(
    "/api/workflows/expression/preview",
    handled(async (c) => c.json(editor.previewExpression(await readJson(c, PreviewBody)))),
  );
}
