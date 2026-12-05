// The MCP routes that connect a server (Pi Web's app/api/mcp/test and sign-in):
//   POST   /api/mcp/test              { scope, name, cwd? } pi connects it once
//   POST   /api/mcp/sign-in           { scope, name, cwd? } start or join `pi mcp login`
//   GET    /api/mcp/sign-in/:flowId   where it stands (the panel polls)
//   POST   /api/mcp/sign-in/:flowId   { redirectUrl } the address the browser was sent back to
//   DELETE /api/mcp/sign-in/:flowId   cancel
import type { Context } from "hono";
import { z } from "zod";
import { readJson, type App } from "@pi2web/server";
import type { McpServerRef } from "@pi2web/shared/mcp-api-responses";
import type { McpConnections } from "../services/mcp/mcp-connections.ts";
import { Refusal, readName, readScope } from "../services/mcp/request.ts";
import { mcpAnswer } from "./mcp-routes.ts";

const Body = z.record(z.string(), z.unknown());
const FlowId = z.string().uuid();

export function mcpConnectRoutes(app: App, connections: McpConnections): void {
  app.post(
    "/api/mcp/test",
    mcpAnswer(async (c) => {
      const body = await readJson(c, Body);
      return c.json(await connections.test(serverOf(body), body.cwd));
    }),
  );

  app.post(
    "/api/mcp/sign-in",
    mcpAnswer(async (c) => {
      const body = await readJson(c, Body);
      return c.json(await connections.signIn(serverOf(body), body.cwd));
    }),
  );

  app.get(
    "/api/mcp/sign-in/:flowId",
    mcpAnswer(async (c) => c.json(connections.flow(flowIdOf(c)))),
  );

  app.post(
    "/api/mcp/sign-in/:flowId",
    mcpAnswer(async (c) => {
      const flowId = flowIdOf(c);
      const body = flowId === undefined ? {} : await readJson(c, Body);
      return c.json(await connections.paste(flowId, body.redirectUrl));
    }),
  );

  app.delete(
    "/api/mcp/sign-in/:flowId",
    mcpAnswer(async (c) => c.json(connections.cancel(flowIdOf(c)))),
  );
}

function serverOf(body: Record<string, unknown>): McpServerRef {
  const scope = readScope(body.scope);
  const name = readName(body.name);
  if (!scope || name === undefined) throw new Refusal(400, "invalid-request", 'scope must be "global" or "project", and name a server name');
  return { scope, name };
}

/** A flow id that is no UUID names no flow. */
function flowIdOf(c: Context): string | undefined {
  const id = FlowId.safeParse(c.req.param("flowId"));
  return id.success ? id.data : undefined;
}
