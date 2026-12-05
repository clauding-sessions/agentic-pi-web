// What the editor asks while a workflow is open: the node catalog, dynamic
// parameter options, agent profiles (listed and saved), validation with
// computed ports and the expression preview (Pi Web's node-types,
// node-options, agents, validate, expression/preview routes and
// lib/workflows/editor-helpers.ts).
import type { FileScope } from "@pi2web/files";
import type { ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";
import type { RunData, WorkflowFile, WorkflowService } from "@pi2web/workflows";
import { WorkflowRunner } from "@pi2web/workflows/engine/runner";
import { nodePorts, resolveOutputNames, type NodeTypeRegistry } from "@pi2web/workflows/registry";
import { checkWorkflowStructure } from "@pi2web/workflows/schema";
import type { z } from "zod";
import type { PreviewBody, SaveProfileBody } from "../models/schemas.ts";
import { ApiError } from "./api-error.ts";
import type { EditorOptions } from "./editor-options.ts";
import { ProfileRefusal, assertFolderAllowed, type AgentProfileDraft, type AgentProfiles, type SkillList } from "./host.ts";

const DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];

type Option = { name: string; value: string; description?: string };

export interface EditorSupportDeps {
  /** Throws while the workflow service is unavailable. */
  service(): WorkflowService;
  ctx: ServerContext;
  scope: FileScope;
  options: EditorOptions;
  profiles?: AgentProfiles | undefined;
  skills?: SkillList | undefined;
}

export class EditorSupport {
  readonly #deps: EditorSupportDeps;
  readonly #catalog: SessionCatalog;

  constructor(deps: EditorSupportDeps) {
    this.#deps = deps;
    this.#catalog = SessionCatalog.shared(deps.ctx.config);
  }

  nodeTypes() {
    const { registry } = this.#deps.service();
    return { nodeTypes: registry.describe(), registryErrors: registry.errors };
  }

  /** The choices of a dynamic parameter; `cwd` is the folder the node works in, where it matters. */
  async nodeOptions(method: string, cwd: string | undefined): Promise<Option[]> {
    const { options, profiles, skills, ctx } = this.#deps;
    switch (method) {
      case "projects":
        return options.projectOptions();
      case "workflows":
        return this.#deps
          .service()
          .store.list()
          .filter((row) => row.triggerTypes.includes("pi.executeWorkflowTrigger"))
          .map((row) => ({ name: row.name, value: row.id, description: row.id }));
      case "agentProfiles": {
        const folder = await options.folderOrHome(cwd);
        return (profiles?.list(folder, options.trust.decisionSync(folder) === true) ?? [])
          .filter((profile) => profile.enabled)
          .map((profile) => ({ name: profile.displayName, value: profile.name, description: `${profile.description}${profile.model ? ` · ${profile.model}` : ""}` }));
      }
      case "skills": {
        // The skills a session in this folder loads (the list of Settings › Skills).
        const listed = (await skills?.(await options.folderOrHome(cwd)).catch(() => [])) ?? [];
        return listed.map((skill) => ({ name: skill.name, value: skill.name, ...(skill.description ? { description: skill.description } : {}) }));
      }
      case "mcpServers":
        return (await options.mcpServerNames(cwd)).map((name) => ({ name, value: name }));
      case "sessions": {
        const sessions = (await this.#catalog.list({ allowStale: true })).slice(0, 200);
        return sessions.map((session) => ({ name: session.name || session.firstMessage.slice(0, 60) || session.id, value: session.id, description: session.cwd }));
      }
      // Paired remote PCs and their folders (the Remote agent node, T12.5); a folder names its PC.
      case "remotePcs":
        return (ctx.remoteTasks?.pcs() ?? []).map((pc) => ({ name: pc.name, value: pc.name, description: pc.online ? pc.folders.join(", ") : "Not connected" }));
      case "remoteFolders":
        return (ctx.remoteTasks?.pcs() ?? []).flatMap((pc) => pc.folders.map((folder) => ({ name: folder, value: folder, description: pc.name })));
      default:
        throw new ApiError("invalid_request", "Unknown options method");
    }
  }

  /** The enabled agent profiles a session in `cwd` (or the home folder) sees. */
  async agents(cwd: string | undefined) {
    const { options, profiles } = this.#deps;
    const folder = await options.folderOrHome(cwd);
    return (profiles?.list(folder, options.trust.decisionSync(folder) === true) ?? [])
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
  }

  /** "Save as agent profile" (06 §2): through the subagents module, so chat and workflows share one list. */
  async saveAgentProfile(body: z.infer<typeof SaveProfileBody>): Promise<{ name: string; scope: string }> {
    const { profiles, scope, options } = this.#deps;
    if (!profiles) throw new ApiError("profiles_unavailable", "Agent profiles are not available");
    const scopeName = body.scope === "project" ? "project" : "global";
    const cwd = body.cwd?.trim() ?? "";
    if (scopeName === "project" && !cwd) throw new ApiError("invalid_request", "A project profile needs the project folder");
    if (scopeName === "project") await assertFolderAllowed(scope, cwd);
    const base = scopeName === "project" ? cwd : await options.folderOrHome(cwd);
    const draft = body.profile;
    const name = draft.name.trim();
    if ((await profiles.sources(base)).some((existing) => existing.name === name && existing.scope === scopeName)) {
      throw new ApiError("profile_exists", `An agent profile named "${name}" exists`);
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
      return { name: saved.name, scope: saved.scope };
    } catch (error) {
      if (error instanceof ProfileRefusal) throw new ApiError("invalid_request", error.message);
      throw error;
    }
  }

  /** Structural issues first; a sound workflow gets the service's issues and its computed ports. */
  validate(value: unknown, forActivation: boolean) {
    if (!value || typeof value !== "object") throw new ApiError("invalid_request", "workflow is required");
    const structural = checkWorkflowStructure(value);
    if (structural.length) return { issues: structural };
    const service = this.#deps.service();
    const workflow = value as WorkflowFile;
    return { issues: service.validate(workflow, { forActivation }), ports: dynamicNodePorts(workflow, service.registry) };
  }

  /** An expression's value at a node and item; its own error is what the preview shows ("x is not defined"). */
  previewExpression(body: z.infer<typeof PreviewBody>): { ok: true; value: unknown; type: string } | { ok: false; error: string } {
    const workflow = { ...(body.workflow as unknown as WorkflowFile), schemaVersion: 1 as const };
    const structural = checkWorkflowStructure(workflow);
    const first = structural[0];
    if (first) throw new ApiError("validation_failed", first.message, { issues: structural });
    const service = this.#deps.service();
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
      return { ok: true, value: value === undefined ? null : value, type: valueType(value) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message.slice(0, 2_000) : "The expression failed" };
    }
  }
}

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
