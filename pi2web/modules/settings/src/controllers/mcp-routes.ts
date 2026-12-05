// Settings › MCP (ADR 0006; Pi Web's app/api/mcp/route.ts):
//   GET  /api/mcp?cwd=   the overview, read from files only (overview.ts)
//   POST /api/mcp        { action, cwd?, ... } one change to one file, answered
//                        with the overview GET would give:
//     enable | disable | remove | sign-out: { scope, name }
//     set-enabled: { enabled, servers: [{ scope, name }] } → per-server `results`
//     set-exposure: { scope, name, exposure }
//     set-in-project: { name, enabled } → a global server on or off in `cwd`'s project
//     undo: { token } (from a remove's `undo`)
//     add: { text, scope, values?, secretReferences?, server?, name?, rawPi?, trustFolder?, confirmHostEnv? }
// Refusals are `{ error, reason, ...params }` with their status (mcpAnswer).
import type { Context } from "hono";
import { z } from "zod";
import { readJson, readQuery, type App } from "@pi2web/server";
import type { McpServerRef } from "@pi2web/shared/mcp-api-responses";
import { MCP_ADD_MAX_TEXT, readMcpAddSecretReferences, readMcpAddValues, type McpAddRequest } from "../services/mcp/add.ts";
import type { McpSettings } from "../services/mcp/mcp-settings.ts";
import { Refusal, readName, readScope } from "../services/mcp/request.ts";
import { MCP_EXPOSURES, isMcpExposure } from "../services/mcp/validate.ts";

const MAX_BULK = 500;
type Json = Record<string, unknown>;

/** The handler's answer, or its refusal as `{ error, reason, ...params }`. */
export function mcpAnswer(handler: (c: Context) => Promise<Response>) {
  return async (c: Context) => {
    try {
      return await handler(c);
    } catch (error) {
      if (error instanceof Refusal) return Response.json(error.body(), { status: error.status });
      throw error;
    }
  };
}

const invalid = (message: string) => new Refusal(400, "invalid-request", message);

export function mcpRoutes(app: App, mcp: McpSettings): void {
  app.get(
    "/api/mcp",
    mcpAnswer(async (c) => {
      c.header("Cache-Control", "no-store");
      const { cwd } = readQuery(c, z.object({ cwd: z.string().max(4096).optional() }));
      return c.json(await mcp.overview(await mcp.project(cwd)));
    }),
  );

  app.post(
    "/api/mcp",
    mcpAnswer(async (c) => {
      const body = await readJson(c, z.record(z.string(), z.unknown()));
      const project = await mcp.project(body.cwd);
      return c.json(await change(mcp, project, body));
    }),
  );
}

/** One `action` of POST /api/mcp, its body checked. */
function change(mcp: McpSettings, project: Awaited<ReturnType<McpSettings["project"]>>, body: Json) {
  const scope = readScope(body.scope);
  const name = readName(body.name);
  const server = (): McpServerRef => {
    if (!scope || name === undefined) throw invalid('scope must be "global" or "project", and name a server name');
    return { scope, name };
  };
  switch (body.action) {
    case "enable":
    case "disable":
      return mcp.switchOne(project, server(), body.action === "enable");
    case "remove":
      return mcp.remove(project, server());
    case "sign-out":
      return mcp.signOut(project, server());
    case "set-enabled": {
      const servers = readServerList(body.servers);
      if (typeof body.enabled !== "boolean" || !servers) throw invalid(`enabled must be a boolean, and servers a list of 1 to ${MAX_BULK} { scope, name }`);
      return mcp.switchMany(project, servers, body.enabled);
    }
    case "set-exposure":
      if (!scope || name === undefined || !isMcpExposure(body.exposure)) throw invalid(`scope must be "global" or "project", name a server name, and exposure one of ${MCP_EXPOSURES.join(", ")}`);
      return mcp.setExposure(project, { scope, name }, body.exposure);
    case "set-in-project":
      if (name === undefined || typeof body.enabled !== "boolean") throw invalid("name must name a global server, and enabled be a boolean");
      return mcp.setInProject(project, name, body.enabled);
    case "undo":
      if (typeof body.token !== "string" || body.token.length === 0 || body.token.length > 100) throw invalid("token must be the token a remove answered with");
      return mcp.undo(project, body.token);
    case "add":
      return mcp.add(project, readAddRequest(body), body.trustFolder === true);
    default:
      throw invalid("action must be add, enable, disable, remove, set-enabled, set-exposure, set-in-project, undo or sign-out");
  }
}

/** 1 to MAX_BULK `{ scope, name }`, each once; undefined when any is not one. */
function readServerList(value: unknown): McpServerRef[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_BULK) return undefined;
  const servers: McpServerRef[] = [];
  for (const item of value as unknown[]) {
    const scope = readScope((item as Json | null)?.scope);
    const name = readName((item as Json | null)?.name);
    if (!scope || name === undefined) return undefined;
    servers.push({ scope, name });
  }
  return [...new Map(servers.map((s) => [`${s.scope}\0${s.name}`, s])).values()];
}

function readAddRequest(body: Json): McpAddRequest {
  const scope = readScope(body.scope);
  const values = readMcpAddValues(body.values);
  const secretReferences = readMcpAddSecretReferences(body.secretReferences);
  const server = body.server ?? 0;
  const confirm = body.confirmHostEnv ?? [];
  const valid = typeof body.text === "string" && body.text.length <= MCP_ADD_MAX_TEXT && scope && values && secretReferences
    && typeof server === "number" && Number.isInteger(server) && server >= 0
    && (body.name === undefined || readName(body.name) !== undefined)
    && (body.rawPi === undefined || typeof body.rawPi === "boolean")
    && (body.trustFolder === undefined || typeof body.trustFolder === "boolean")
    && Array.isArray(confirm) && confirm.length <= 100 && confirm.every((n) => typeof n === "string");
  if (!valid) {
    throw invalid(`add needs text (at most ${MCP_ADD_MAX_TEXT} characters), scope, and optionally values, secretReferences, server, name, rawPi, trustFolder and confirmHostEnv`);
  }
  return {
    text: body.text as string,
    values,
    secretReferences,
    server,
    ...(typeof body.name === "string" ? { name: body.name } : {}),
    scope,
    rawPi: body.rawPi === true,
    confirmHostEnv: confirm as string[],
  };
}
