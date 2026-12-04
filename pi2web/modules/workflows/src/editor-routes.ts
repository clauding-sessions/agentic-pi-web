// What the editor asks while a workflow is open: the node catalog, dynamic
// parameter options, agent profiles, validation with computed ports and the
// expression preview (Pi Web's node-types, node-options, agents, validate,
// expression/preview routes and lib/workflows/editor-helpers.ts).
import { join } from "node:path";
import { TrustStore, readJsonObjectSync } from "@pi2web/pi-config";
import { readJson, readQuery, type App } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";
import type { RunData, WorkflowFile } from "@pi2web/workflows";
import { WorkflowRunner } from "@pi2web/workflows/engine/runner";
import { nodePorts, resolveOutputNames, type NodeTypeRegistry } from "@pi2web/workflows/registry";
import { checkWorkflowStructure } from "@pi2web/workflows/schema";
import { ProfileRefusal, assertFolderAllowed, type AgentProfileDraft } from "./host.ts";
import { ApiError, handled, type RouteDeps } from "./http.ts";
import { AgentsQuery, NodeOptionsBody, PreviewBody, SaveProfileBody, ValidateBody } from "./schemas.ts";

const MCP_FILE_BYTES = 1024 * 1024;
const DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];

/** Ports only for nodes whose type computes them from parameters; the catalog covers the rest. */
function dynamicNodePorts(workflow: Pick<WorkflowFile, "nodes">, registry: NodeTypeRegistry) {
  const result: Record<string, { inputs: unknown[]; outputs: unknown[]; outputNames: string[] }> = {};
  for (const node of workflow.nodes) {
    const definition = registry.get(node.type)?.definition;
    if (!definition) continue;
    if (typeof definition.inputs !== "function" && typeof definition.outputs !== "function" && typeof definition.outputNames !== "function") continue;
    const ports = nodePorts(definition, { parameters: node.parameters, ...(node.onError ? { onError: node.onError } : {}) });
    result[node.name] = { ...ports, outputNames: resolveOutputNames(definition, node.parameters) };
  }
  return result;
}

function valueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (value instanceof Date) return "date";
  return typeof value;
}

export function editorRoutes(app: App, deps: RouteDeps): void {
  const { ctx, scope } = deps;
  const catalog = SessionCatalog.shared(ctx.config);
  const trust = new TrustStore(ctx.config.piAgentDir);

  /** A folder the client names, if the file scope allows it; else the home folder (profiles, skills). */
  const folderOrHome = async (cwd: string | undefined) => {
    const value = cwd?.trim();
    return value && value.startsWith("/") && (await scope.allows(value)) ? value : ctx.config.home;
  };

  /** Folders Pi2Web works in, newest session first: the projects a Pi Agent node can use. */
  const projectOptions = async () => {
    const latest = new Map<string, number>();
    for (const session of await catalog.list({ allowStale: true })) {
      const time = Date.parse(session.modified) || 0;
      for (const folder of [session.cwd, session.projectRoot]) {
        if (folder) latest.set(folder, Math.max(latest.get(folder) ?? 0, time));
      }
    }
    return [...latest.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .map(([folder]) => ({ name: folder.split(/[\\/]/).filter(Boolean).pop() ?? folder, value: folder, description: folder }));
  };

  /** Server names in mcp.json, the global one and a trusted project's: the MCP sub-node's picker. */
  const mcpServerNames = async (cwd: string | undefined) => {
    const files = [join(ctx.config.piAgentDir, "mcp.json")];
    if (cwd?.startsWith("/") && (await scope.allows(cwd))) {
      const trusted = await trust.status(cwd, ctx.config.home).then((status) => status.trusted, () => false);
      if (trusted) files.push(join(cwd, ".pi", "mcp.json"));
    }
    const names = new Set<string>();
    for (const file of files) {
      const servers = readJsonObjectSync(file, MCP_FILE_BYTES)?.mcpServers;
      if (servers && typeof servers === "object" && !Array.isArray(servers)) for (const name of Object.keys(servers)) names.add(name);
    }
    return [...names].sort();
  };

  app.get(
    "/api/workflows/node-types",
    handled((c) => {
      const { registry } = deps.service();
      c.header("Cache-Control", "no-cache");
      return c.json({ nodeTypes: registry.describe(), registryErrors: registry.errors });
    }),
  );

  app.post(
    "/api/workflows/node-options",
    handled(async (c) => {
      const body = await readJson(c, NodeOptionsBody);
      switch (body.method) {
        case "projects":
          return c.json({ options: await projectOptions() });
        case "workflows": {
          const options = deps
            .service()
            .store.list()
            .filter((row) => row.triggerTypes.includes("pi.executeWorkflowTrigger"))
            .map((row) => ({ name: row.name, value: row.id, description: row.id }));
          return c.json({ options });
        }
        case "agentProfiles": {
          const cwd = await folderOrHome(body.cwd);
          const trusted = trust.decisionSync(cwd) === true;
          const options = (deps.profiles?.list(cwd, trusted) ?? [])
            .filter((profile) => profile.enabled)
            .map((profile) => ({ name: profile.displayName, value: profile.name, description: `${profile.description}${profile.model ? ` · ${profile.model}` : ""}` }));
          return c.json({ options });
        }
        case "skills": {
          // The skills a session in this folder loads (the list of Settings › Skills).
          const skills = (await deps.skills?.(await folderOrHome(body.cwd)).catch(() => [])) ?? [];
          return c.json({ options: skills.map((skill) => ({ name: skill.name, value: skill.name, ...(skill.description ? { description: skill.description } : {}) })) });
        }
        case "mcpServers":
          return c.json({ options: (await mcpServerNames(body.cwd)).map((name) => ({ name, value: name })) });
        case "sessions": {
          const sessions = (await catalog.list({ allowStale: true })).slice(0, 200);
          return c.json({ options: sessions.map((session) => ({ name: session.name || session.firstMessage.slice(0, 60) || session.id, value: session.id, description: session.cwd })) });
        }
        default:
          throw new ApiError("invalid_request", "Unknown options method");
      }
    }),
  );

  app.get(
    "/api/workflows/agents",
    handled(async (c) => {
      const cwd = await folderOrHome(readQuery(c, AgentsQuery).cwd);
      const profiles = (deps.profiles?.list(cwd, trust.decisionSync(cwd) === true) ?? [])
        .filter((profile) => profile.enabled)
        .map((profile) => ({
          name: profile.name,
          displayName: profile.displayName,
          description: profile.description,
          ...(profile.color ? { color: profile.color } : {}),
          scope: profile.scope,
          ...(profile.model ? { model: profile.model } : {}),
          ...(profile.thinking ? { thinking: profile.thinking } : {}),
          ...(profile.skills ? { skills: profile.skills } : {}),
          mcp: profile.mcp === "on",
          tools: profile.tools,
        }));
      return c.json({ profiles });
    }),
  );

  // "Save as agent profile" (06 §2): through the subagents module, so chat and workflows share one list.
  app.post(
    "/api/workflows/agents",
    handled(async (c) => {
      const body = await readJson(c, SaveProfileBody);
      const profiles = deps.profiles;
      if (!profiles) throw new ApiError("invalid_request", "Agent profiles are not available", 503);
      const scopeName = body.scope === "project" ? "project" : "global";
      const cwd = body.cwd?.trim() ?? "";
      if (scopeName === "project" && !cwd) throw new ApiError("invalid_request", "A project profile needs the project folder");
      if (scopeName === "project") await assertFolderAllowed(scope, cwd);
      const base = scopeName === "project" ? cwd : await folderOrHome(cwd);
      const draft = body.profile;
      const name = draft.name.trim();
      if ((await profiles.sources(base)).some((existing) => existing.name === name && existing.scope === scopeName)) {
        throw new ApiError("profile_exists", `An agent profile named "${name}" exists`, 409);
      }
      const profile: AgentProfileDraft = {
        displayName: draft.name,
        description: draft.name,
        systemPrompt: "",
        tools: DEFAULT_TOOLS,
        loadSkills: true,
        loadExtensions: true,
        inheritContext: false,
        runInBackground: false,
        promptMode: "append",
        enabled: true,
        ...Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== undefined)),
        name,
      };
      try {
        const saved = await profiles.save(base, scopeName, profile);
        return c.json({ profile: { name: saved.name, scope: saved.scope } }, 201);
      } catch (error) {
        if (error instanceof ProfileRefusal) throw new ApiError("invalid_request", error.message);
        throw error;
      }
    }),
  );

  app.post(
    "/api/workflows/validate",
    handled(async (c) => {
      const body = await readJson(c, ValidateBody);
      if (!body.workflow || typeof body.workflow !== "object") throw new ApiError("invalid_request", "workflow is required");
      const structural = checkWorkflowStructure(body.workflow);
      if (structural.length) return c.json({ issues: structural });
      const service = deps.service();
      const workflow = body.workflow as WorkflowFile;
      return c.json({ issues: service.validate(workflow, { forActivation: body.forActivation === true }), ports: dynamicNodePorts(workflow, service.registry) });
    }),
  );

  app.post(
    "/api/workflows/expression/preview",
    handled(async (c) => {
      const body = await readJson(c, PreviewBody);
      const workflow = { ...(body.workflow as unknown as WorkflowFile), schemaVersion: 1 as const };
      const structural = checkWorkflowStructure(workflow);
      const first = structural[0];
      if (first) throw new ApiError("validation_failed", first.message, 422, { issues: structural });
      const service = deps.service();
      const runner = new WorkflowRunner({
        executionId: "preview",
        workflow,
        mode: "manual",
        registry: service.registry,
        pinData: workflow.pinData ?? {},
        statics: { timezone: workflow.settings.timezone ?? service.settings.get().timezone, vars: service.settings.variableMap(), env: {} },
      });
      const expression = body.expression.startsWith("=") ? body.expression : `=${body.expression}`;
      try {
        const value = runner.previewExpression(body.nodeName, expression, (body.runData ?? {}) as RunData, body.itemIndex ?? 0);
        return c.json({ ok: true, value: value === undefined ? null : value, type: valueType(value) });
      } catch (error) {
        // The expression's own error is what the preview shows ("x is not defined").
        return c.json({ ok: false, error: error instanceof Error ? error.message.slice(0, 2_000) : "The expression failed" });
      }
    }),
  );
}
