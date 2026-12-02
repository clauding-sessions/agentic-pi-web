// The MCP routes that connect a server (Pi Web's app/api/mcp/test and sign-in):
//   POST   /api/mcp/test              { scope, name, cwd? } pi connects it once (test.ts)
//   POST   /api/mcp/sign-in           { scope, name, cwd? } start or join `pi mcp login` (sign-in.ts)
//   GET    /api/mcp/sign-in/:flowId   where it stands (the panel polls)
//   POST   /api/mcp/sign-in/:flowId   { redirectUrl } the address the browser was sent back to
//   DELETE /api/mcp/sign-in/:flowId   cancel
// Each connection may run what the entry runs (its command, `!command`
// values), so it passes every check a session's start would
// (readConnectableEntry): read from its file, valid, no P2W_PASSWORD, a
// project entry only in a trusted folder. A global stdio server runs in the
// panel's folder when it has one, else in the home folder.
import { z } from "zod";
import type { FileScope } from "@pi2web/files";
import { readJson, type App, type ServerContext } from "@pi2web/server";
import type { McpTestResult } from "@pi2web/shared/mcp-api-types";
import { mcpOAuthUrl } from "./files.ts";
import { readConnectableEntry, readName, readScope, Refusal, validateProject, type ConnectableEntry, type McpProject } from "./request.ts";
import { cancelMcpSignIn, pasteMcpSignInRedirect, readMcpSignIn, startMcpSignIn } from "./sign-in.ts";
import { piMcpPlace } from "./sign-out.ts";
import { recordMcpStatus } from "./status.ts";
import { testMcpServer } from "./test.ts";

const FlowId = z.string().uuid();

export function mcpConnectRoutes(app: App, ctx: ServerContext, scope: FileScope): void {
  const { piAgentDir: agentDir, home } = ctx.config;
  const refuse = (r: Refusal) => Response.json(r.body(), { status: r.status });

  const readEntry = async (body: Record<string, unknown>): Promise<{ entry: ConnectableEntry; project?: McpProject } | Refusal> => {
    const entryScope = readScope(body.scope);
    const name = readName(body.name);
    if (!entryScope || name === undefined) return new Refusal(400, "invalid-request", 'scope must be "global" or "project", and name a server name');
    let project: McpProject | undefined;
    if (body.cwd !== undefined && body.cwd !== null) {
      const checked = await validateProject(body.cwd, scope);
      if (checked instanceof Refusal) return checked;
      project = checked;
    }
    const entry = await readConnectableEntry({ agentDir, home, scope: entryScope, name, ...(project ? { project } : {}) });
    return entry instanceof Refusal ? entry : { entry, ...(project ? { project } : {}) };
  };

  const test = async (entry: ConnectableEntry, project: McpProject | undefined, afterSignIn = false): Promise<McpTestResult> => {
    const result = await testMcpServer(ctx, entry.name, entry.config, project?.cwd ?? home);
    const recorded = afterSignIn ? { ...result, afterSignIn: true as const } : result;
    recordMcpStatus(entry, entry.configKey, { origin: "test", ...recorded });
    return recorded;
  };

  app.post("/api/mcp/test", async (c) => {
    const read = await readEntry(await readJson(c, z.record(z.string(), z.unknown())));
    if (read instanceof Refusal) return refuse(read);
    const { entry, project } = read;
    return c.json({ scope: entry.scope, name: entry.name, configKey: entry.configKey, result: await test(entry, project) });
  });

  app.post("/api/mcp/sign-in", async (c) => {
    const read = await readEntry(await readJson(c, z.record(z.string(), z.unknown())));
    if (read instanceof Refusal) return refuse(read);
    const { entry, project } = read;
    const url = mcpOAuthUrl(entry.config);
    if (url === undefined) return refuse(new Refusal(409, "sign-in-not-oauth", `MCP server "${entry.name}" does not use OAuth: only an HTTP server without an Authorization header does`, { name: entry.name }));
    const place = await piMcpPlace(entry.scope, entry.override, project);
    const { flow, joined } = await startMcpSignIn({
      scope: entry.scope,
      name: entry.name,
      configKey: entry.configKey,
      url,
      config: entry.config,
      ...(place.local ? { cwd: place.cwd } : {}),
      spawn: (args, options) => ctx.processes.spawnCli(args, options),
      path: process.env.PATH ?? "",
      afterSignIn: () => test(entry, project, true),
    });
    if (!place.local) await place.cleanup();
    return c.json({ ...flow, ...(joined ? { joined: true as const } : {}) });
  });

  const unknown = () => refuse(new Refusal(404, "sign-in-unknown", "No sign-in has that id: it ended over a minute ago, or Pi2Web restarted"));
  app.get("/api/mcp/sign-in/:flowId", (c) => {
    const id = FlowId.safeParse(c.req.param("flowId"));
    const flow = id.success ? readMcpSignIn(id.data) : undefined;
    return flow ? c.json(flow) : unknown();
  });
  app.post("/api/mcp/sign-in/:flowId", async (c) => {
    const id = FlowId.safeParse(c.req.param("flowId"));
    if (!id.success) return unknown();
    const body = await readJson(c, z.record(z.string(), z.unknown()));
    const result = await pasteMcpSignInRedirect(id.data, body.redirectUrl);
    return result.ok ? c.json(result.flow) : refuse(new Refusal(result.status, result.reason, result.error));
  });
  app.delete("/api/mcp/sign-in/:flowId", (c) => {
    const id = FlowId.safeParse(c.req.param("flowId"));
    const flow = id.success ? cancelMcpSignIn(id.data) : undefined;
    return flow ? c.json(flow) : unknown();
  });
}
