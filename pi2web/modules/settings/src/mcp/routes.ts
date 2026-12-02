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
// Open sessions apply a change after /reload, as with `pi mcp add`.
import { z } from "zod";
import type { FileScope } from "@pi2web/files";
import { childEnv, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import type { McpActionItemResult, McpActionResponse } from "@pi2web/shared/mcp-api-responses";
import type { McpServerRef } from "@pi2web/shared/mcp-api-responses";
import { suggestFreeName } from "@pi2web/shared/mcp-import";
import { MCP_ADD_MAX_TEXT, prepareMcpAdd, readMcpAddSecretReferences, readMcpAddValues, type McpAddRequest } from "./add.ts";
import { insertMcpServer, McpConfigWriteError, removeMcpServer, setMcpServerEnabledInProject, setMcpServerExposure, setMcpServersEnabled, type McpEnabledOutcome } from "./config-file.ts";
import { describeConfigs, readMcpServerDefinition } from "./describe.ts";
import { readMcpOverview } from "./overview.ts";
import { Refusal, readName, readScope, validateProject, writeRefusal, writeTarget, type McpProject } from "./request.ts";
import { signOutMcpServer } from "./sign-out.ts";
import { holdRemovedEntry, returnRemovedEntry, takeRemovedEntry } from "./undo.ts";
import { MCP_EXPOSURES, isMcpExposure, VALUE_PARSERS } from "./validate.ts";
import { findWebPasswordField } from "@pi2web/shared/mcp-config-values";
import { trustFreshFolderAndWrite } from "./trust-fresh.ts";

const MAX_BULK = 500;
type Json = Record<string, unknown>;

export function mcpRoutes(app: App, ctx: ServerContext, scope: FileScope): void {
  const { piAgentDir: agentDir, home } = ctx.config;
  const overview = async (project: McpProject | undefined, extra: Partial<McpActionResponse> = {}) => ({ ...(await readMcpOverview({ agentDir, home, ...(project ? { project } : {}) })), ...extra });
  const refuse = (r: Refusal) => Response.json(r.body(), { status: r.status });

  app.get("/api/mcp", async (c) => {
    c.header("Cache-Control", "no-store");
    const { cwd } = readQuery(c, z.object({ cwd: z.string().max(4096).optional() }));
    let project: McpProject | undefined;
    if (cwd !== undefined) {
      const checked = await validateProject(cwd, scope);
      if (checked instanceof Refusal) return refuse(checked);
      project = checked;
    }
    return c.json(await overview(project));
  });

  const webPassword = (_name: string, entry: Record<string, unknown>) => (findWebPasswordField(entry, VALUE_PARSERS) ? ("web-password" as const) : undefined);
  const outcomeRefusal = (outcome: McpEnabledOutcome<"web-password">, path: string): Refusal | undefined => {
    const { name } = outcome;
    if (outcome.outcome === "missing") return new Refusal(409, "server-missing", `${path} does not define MCP server "${name}"`, { path, name });
    if (outcome.outcome === "not-an-object") return new Refusal(409, "entry-not-object", `${path} defines MCP server "${name}" as something other than an object, so it has nothing to switch`, { path, name });
    if (outcome.outcome === "refused") return new Refusal(409, "web-password", `"${name}" references P2W_PASSWORD, so Pi2Web does not turn it on`, { name });
    return undefined;
  };

  async function switchServers(project: McpProject | undefined, servers: McpServerRef[], enabled: boolean, bulk: boolean) {
    const results = new Map<string, McpActionItemResult>();
    const key = (s: McpServerRef) => `${s.scope}\0${s.name}`;
    for (const fileScope of ["global", "project"] as const) {
      const group = servers.filter((s) => s.scope === fileScope);
      if (group.length === 0) continue;
      const target = await writeTarget(fileScope, project, agentDir, home);
      if (target instanceof Refusal) {
        if (!bulk) return refuse(target);
        for (const s of group) results.set(key(s), target.item(s));
        continue;
      }
      try {
        const { value, path } = await setMcpServersEnabled(target, group.map((s) => s.name), enabled, enabled ? webPassword : undefined);
        for (const outcome of value) {
          const server = { scope: fileScope, name: outcome.name };
          const refused = outcomeRefusal(outcome, path);
          if (refused && !bulk) return refuse(refused);
          results.set(key(server), refused?.item(server) ?? server);
        }
      } catch (error) {
        if (!bulk) return refuse(writeRefusal(error));
        for (const s of group) results.set(key(s), writeRefusal(error).item(s));
      }
    }
    return Response.json(await overview(project, bulk ? { results: servers.map((s) => results.get(key(s)) ?? s) } : {}));
  }

  async function setExposure(project: McpProject | undefined, server: McpServerRef, exposure: (typeof MCP_EXPOSURES)[number]) {
    const target = await writeTarget(server.scope, project, agentDir, home);
    if (target instanceof Refusal) return refuse(target);
    try {
      const { value, path } = await setMcpServerExposure(target, server.name, exposure);
      const refused = outcomeRefusal(value, path);
      if (refused) return refuse(refused);
    } catch (error) {
      return refuse(writeRefusal(error));
    }
    return Response.json(await overview(project));
  }

  async function setInProject(project: McpProject | undefined, name: string, enabled: boolean) {
    const target = await writeTarget("project", project, agentDir, home);
    if (target instanceof Refusal) return refuse(target);
    if (target.scope !== "project") return refuse(new Refusal(500, "internal", "No project file to write to"));
    const global = await readMcpServerDefinition({ agentDir, scope: "global", name });
    if (!global) return refuse(new Refusal(409, "server-missing", `The global mcp.json does not define MCP server "${name}"`, { name }));
    if (global.info.invalidError !== undefined || !global.config) return refuse(new Refusal(409, "server-invalid", global.info.invalidError ?? "cannot be read", { name }));
    if (enabled && findWebPasswordField(global.config, VALUE_PARSERS)) return refuse(new Refusal(409, "web-password", `"${name}" references P2W_PASSWORD, so Pi2Web does not turn it on`, { name }));
    try {
      const { value, path } = await setMcpServerEnabledInProject(target, name, enabled);
      const refused = outcomeRefusal(value, path);
      if (refused) return refuse(refused);
    } catch (error) {
      return refuse(writeRefusal(error));
    }
    return Response.json(await overview(project));
  }

  async function remove(project: McpProject | undefined, server: McpServerRef) {
    const target = await writeTarget(server.scope, project, agentDir, home);
    if (target instanceof Refusal) return refuse(target);
    try {
      const removed = await removeMcpServer(target, server.name);
      const { token, expiresAt } = holdRemovedEntry({ ...server, path: removed.path, ...(target.scope === "project" ? { cwd: target.cwd } : {}), entry: removed.value.entry, index: removed.value.index });
      return Response.json(await overview(project, { undo: { ...server, token, path: removed.path, expiresInMs: Math.max(0, expiresAt - Date.now()) } }));
    } catch (error) {
      return refuse(writeRefusal(error));
    }
  }

  async function undo(project: McpProject | undefined, token: string) {
    const held = takeRemovedEntry(token);
    if (!held) return refuse(new Refusal(410, "undo-unavailable", "Nothing to undo: the removal is unknown, already undone, or older than 60 seconds"));
    let failure: Refusal | undefined;
    try {
      const heldProject = held.scope === "project" ? await validateProject(held.cwd, scope) : undefined;
      if (heldProject instanceof Refusal) failure = heldProject;
      else {
        const target = await writeTarget(held.scope, heldProject, agentDir, home);
        if (target instanceof Refusal) failure = target;
        else await insertMcpServer(target, held.name, held.entry, held.index);
      }
    } catch (error) {
      failure = error instanceof McpConfigWriteError && error.reason === "name-taken"
        ? new Refusal(409, "undo-name-taken", `${error.path} defines "${held.name}" again, so the removal is not undone`, { path: error.path, name: held.name })
        : writeRefusal(error);
    }
    if (failure) {
      returnRemovedEntry(held);
      return refuse(failure);
    }
    return Response.json(await overview(project, { restored: { scope: held.scope, name: held.name } }));
  }

  const namesInFile = async (project: McpProject | undefined, fileScope: "global" | "project") =>
    (await describeConfigs({ agentDir, ...(fileScope === "project" && project ? { project } : {}) }).catch(() => ({ described: [] }))).described
      .filter((d) => d.info.scope === fileScope)
      .map((d) => d.info.name);

  async function add(project: McpProject | undefined, body: Json) {
    const fileScope = readScope(body.scope);
    const values = readMcpAddValues(body.values);
    const secretReferences = readMcpAddSecretReferences(body.secretReferences);
    const server = body.server ?? 0;
    const confirm = body.confirmHostEnv ?? [];
    if (typeof body.text !== "string" || body.text.length > MCP_ADD_MAX_TEXT || !fileScope || !values || !secretReferences || typeof server !== "number" || !Number.isInteger(server) || server < 0
      || (body.name !== undefined && readName(body.name) === undefined) || (body.rawPi !== undefined && typeof body.rawPi !== "boolean") || (body.trustFolder !== undefined && typeof body.trustFolder !== "boolean")
      || !Array.isArray(confirm) || confirm.length > 100 || !confirm.every((n) => typeof n === "string")) {
      return refuse(new Refusal(400, "invalid-request", `add needs text (at most ${MCP_ADD_MAX_TEXT} characters), scope, and optionally values, secretReferences, server, name, rawPi, trustFolder and confirmHostEnv`));
    }
    const request: McpAddRequest = { text: body.text, values, secretReferences, server, ...(typeof body.name === "string" ? { name: body.name } : {}), scope: fileScope, rawPi: body.rawPi === true, confirmHostEnv: confirm as string[] };
    if (fileScope === "project" && !project) return refuse(new Refusal(400, "invalid-request", "A project server needs the project's cwd"));
    const trustFolder = fileScope === "project" && body.trustFolder === true && project !== undefined;
    const target = trustFolder ? undefined : await writeTarget(fileScope, project, agentDir, home);
    if (target instanceof Refusal) return refuse(target);
    const taken = await namesInFile(project, fileScope);
    const prepared = prepareMcpAdd(request, { takenNames: taken, environment: childEnv(process.env) });
    if (!prepared.ok) {
      const { status, reason, error, ok: _ok, ...params } = prepared;
      return refuse(new Refusal(status, reason, error, params));
    }
    const { name, entry } = prepared;
    const insertRefusal = async (error: unknown) =>
      error instanceof McpConfigWriteError && error.reason === "name-taken" && error.serverName !== undefined
        ? new Refusal(409, "name-taken", error.message, { path: error.path, name: error.serverName, suggestedName: suggestFreeName(error.serverName, await namesInFile(project, fileScope)) })
        : writeRefusal(error);
    if (trustFolder && project) {
      const projectTarget = { scope: "project" as const, cwd: project.cwd, fileScope: project.scope };
      const result = await trustFreshFolderAndWrite(project.cwd, () => insertMcpServer(projectTarget, name, entry), { agentDir, home, knownFolders: await scope.roots() });
      if (!result.ok) {
        if (result.reason === "trust-too-broad") return refuse(new Refusal(409, "trust-too-broad", result.error, { breadth: result.breadth }));
        if (result.reason === "folder-not-fresh") return refuse(new Refusal(409, "folder-not-fresh", result.error, result.status ? { trust: result.status } : {}));
        if (result.reason === "trust-unreadable") return refuse(new Refusal(409, "trust-unreadable", result.error));
        const failure = await insertRefusal(result.writeError);
        if (result.rollbackError === undefined) return refuse(failure);
        return refuse(new Refusal(failure.status, failure.reason, `${failure.error}; the folder stays trusted, since taking the trust back failed: ${result.rollbackError}`, { ...failure.params, trustKept: true, ...(result.status ? { trust: result.status } : {}) }));
      }
      await ctx.processes.close("control");
      return Response.json(await overview(project, { added: { scope: fileScope, name, path: result.value.path }, trust: result.status, trustedFolder: true }));
    }
    if (!target) return refuse(new Refusal(500, "internal", "No file to write to"));
    try {
      const { path } = await insertMcpServer(target, name, entry);
      return Response.json(await overview(project, { added: { scope: fileScope, name, path } }));
    } catch (error) {
      return refuse(await insertRefusal(error));
    }
  }

  app.post("/api/mcp", async (c) => {
    const body = await readJson(c, z.record(z.string(), z.unknown()));
    let project: McpProject | undefined;
    if (body.cwd !== undefined && body.cwd !== null) {
      const checked = await validateProject(body.cwd, scope);
      if (checked instanceof Refusal) return refuse(checked);
      project = checked;
    }
    const fileScope = readScope(body.scope);
    const name = readName(body.name);
    switch (body.action) {
      case "enable":
      case "disable":
      case "remove":
      case "sign-out": {
        if (!fileScope || name === undefined) return refuse(new Refusal(400, "invalid-request", 'scope must be "global" or "project", and name a server name'));
        if (body.action === "remove") return remove(project, { scope: fileScope, name });
        if (body.action === "sign-out") {
          const result = await signOutMcpServer(ctx, { scope: fileScope, name, ...(project ? { project } : {}) });
          return result instanceof Refusal ? refuse(result) : Response.json(await overview(project, { signedOut: { scope: fileScope, name, removed: result } }));
        }
        return switchServers(project, [{ scope: fileScope, name }], body.action === "enable", false);
      }
      case "set-enabled": {
        const list = Array.isArray(body.servers) && body.servers.length > 0 && body.servers.length <= MAX_BULK ? body.servers : undefined;
        const servers = list?.map((s: unknown) => ({ scope: readScope((s as Json | null)?.scope), name: readName((s as Json | null)?.name) }));
        if (typeof body.enabled !== "boolean" || !servers || servers.some((s) => !s.scope || s.name === undefined)) {
          return refuse(new Refusal(400, "invalid-request", `enabled must be a boolean, and servers a list of 1 to ${MAX_BULK} { scope, name }`));
        }
        const unique = [...new Map(servers.map((s) => [`${s.scope}\0${s.name}`, s as McpServerRef])).values()];
        return switchServers(project, unique, body.enabled, true);
      }
      case "set-exposure":
        if (!fileScope || name === undefined || !isMcpExposure(body.exposure)) return refuse(new Refusal(400, "invalid-request", `scope must be "global" or "project", name a server name, and exposure one of ${MCP_EXPOSURES.join(", ")}`));
        return setExposure(project, { scope: fileScope, name }, body.exposure);
      case "set-in-project":
        if (name === undefined || typeof body.enabled !== "boolean") return refuse(new Refusal(400, "invalid-request", "name must name a global server, and enabled be a boolean"));
        return setInProject(project, name, body.enabled);
      case "undo":
        if (typeof body.token !== "string" || body.token.length === 0 || body.token.length > 100) return refuse(new Refusal(400, "invalid-request", "token must be the token a remove answered with"));
        return undo(project, body.token);
      case "add":
        return add(project, body);
      default:
        return refuse(new Refusal(400, "invalid-request", "action must be add, enable, disable, remove, set-enabled, set-exposure, set-in-project, undo or sign-out"));
    }
  });
}
