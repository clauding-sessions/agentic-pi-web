// The builder session's tools (10-builder.md §2, Pi Web's builtin:workflow-builder): their
// definitions for the bridge, and what a call of one answers. The workflow is the one the
// session's own file names (proc.workflow), never one the call names. Parameters are checked
// here; the answers carry no credential value and no folder outside the file scope.
import { BUILDER_TOOL_NAMES, type BuilderToolName } from "@pi2web/shared/workflow-session";
import type { WorkflowToolDef } from "@pi2web/bridge";
import { WorkflowError } from "@pi2web/workflows";
import { proposalReply, truncateResult, type WorkflowBuilder } from "@pi2web/workflows/builder/host";
import { z } from "zod";
import type { EditorOptions } from "./editor-options.ts";
import type { AgentProfiles, SkillList } from "./host.ts";

const LIST_TIMEOUT_MS = 60_000;
/** The test run's own limit is ten minutes; the bridge waits a little longer. */
const TEST_RUN_TIMEOUT_MS = 11 * 60_000;

const cwdParameter = { type: "string", description: "Project folder whose project profiles, skills or servers to include" };
const objectSchema = { type: "object" };
const empty = { type: "object", properties: {} };

const DEFINITIONS: Record<BuilderToolName, Omit<WorkflowToolDef, "name" | "timeoutMs">> = {
  workflow_get: { label: "Get workflow", description: "The workflow as it is in the editor now (unsaved edits included), its issues, and whether your last proposal was accepted or rejected.", parameters: empty },
  node_types_list: { label: "List node types", description: "All node types: type, name, description, group (trigger, agent, subnode, flow, transform, action, core), ports.", parameters: { type: "object", properties: { category: { type: "string", description: "Only this group, e.g. trigger or subnode" } } } },
  node_type_get: { label: "Get node type", description: "One node type with all its parameters (properties, defaults, options, displayOptions).", parameters: { type: "object", properties: { type: { type: "string", description: "e.g. pi.agent or core.if" } }, required: ["type"] } },
  agent_profiles_list: { label: "List agent profiles", description: "The person's own agent profiles (Settings › Agents), usable as Pi Agent nodes and subagents.", parameters: { type: "object", properties: { cwd: cwdParameter } } },
  models_list: { label: "List models", description: "Models with configured credentials, as provider/model, with reasoning support and price (US dollars per million input and output tokens) where pi knows it.", parameters: empty },
  skills_list: { label: "List skills", description: "Skills a session in the folder can load.", parameters: { type: "object", properties: { cwd: cwdParameter } } },
  mcp_servers_list: { label: "List MCP servers", description: "MCP servers configured in mcp.json (global, and the project's when trusted).", parameters: { type: "object", properties: { cwd: cwdParameter } } },
  projects_list: { label: "List projects", description: "Project folders Pi2Web knows, newest first; a Pi Agent's cwd must be one of them.", parameters: empty },
  workflows_list: { label: "List workflows", description: "Other workflows; `callable` ones have an Execute Workflow Trigger (for Execute Workflow and Workflow Tool).", parameters: empty },
  credentials_list: { label: "List credentials", description: "Credentials by id, name and type (never their values).", parameters: empty },
  workflow_validate: { label: "Validate workflow", description: "Issues of a complete workflow, without proposing it.", parameters: { type: "object", properties: { workflow: objectSchema }, required: ["workflow"] } },
  workflow_propose: {
    label: "Propose workflow",
    description: "Proposes a change, shown to the person on the canvas to accept or discard. Send `workflow` (complete) or `patch` (RFC 6902 JSON Patch against workflow_get's workflow). Replaces your previous proposal. Returns its id and issues.",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "One or two sentences for the person: what changes and why" },
        workflow: objectSchema,
        patch: { type: "array", items: { type: "object", properties: { op: { type: "string" }, path: { type: "string" }, from: { type: "string" }, value: {} }, required: ["op", "path"] } },
      },
      required: ["summary"],
    },
  },
  workflow_test_run: {
    label: "Test-run proposal",
    description: "Runs the open proposal once as a test. Agent nodes and nodes with side effects only simulate (dry run, free). `realAgents: true` runs them for real after the person confirms. Returns per node the status, item counts, the first items and errors.",
    parameters: {
      type: "object",
      properties: {
        proposalId: { type: "string" },
        startItems: { type: "array", items: objectSchema, description: "JSON of the trigger's items; default: an example item of the trigger type" },
        realAgents: { type: "boolean", default: false },
      },
      required: ["proposalId"],
    },
  },
};

export function builderToolDefs(): WorkflowToolDef[] {
  return BUILDER_TOOL_NAMES.map((name) => ({ name, ...DEFINITIONS[name], timeoutMs: name === "workflow_test_run" ? TEST_RUN_TIMEOUT_MS : LIST_TIMEOUT_MS }));
}

const Cwd = z.object({ cwd: z.string().max(4096).optional() });
const Category = z.object({ category: z.string().max(100).optional() });
const TypeName = z.object({ type: z.string().min(1).max(200) });
const Candidate = z.object({ workflow: z.record(z.string(), z.unknown()) });
const Patch = z.array(z.object({ op: z.string().max(20), path: z.string().max(4096), from: z.string().max(4096).optional(), value: z.unknown().optional() })).max(1000);
const Propose = z.object({ summary: z.string().max(4000).optional(), workflow: z.record(z.string(), z.unknown()).optional(), patch: Patch.optional() });
export const TestRun = z.object({ proposalId: z.string().min(1).max(100), startItems: z.array(z.record(z.string(), z.unknown())).max(100).optional(), realAgents: z.boolean().optional() });

function parsed<T>(schema: z.ZodType<T>, params: unknown): T {
  const result = schema.safeParse(params ?? {});
  if (!result.success) throw new WorkflowError("invalid_parameter", "The tool's arguments are not valid");
  return result.data;
}

export interface BuilderLists {
  options: EditorOptions;
  profiles?: AgentProfiles | undefined;
  skills?: SkillList | undefined;
  models(): Promise<{ provider: string; id: string; name?: string; reasoning?: boolean; contextWindow?: number; cost?: { input: number; output: number } }[]>;
}

/** One call of a builder tool other than the test run; the answer is the tool's text. */
export async function builderCall(builder: WorkflowBuilder, workflowId: string, tool: BuilderToolName, params: unknown, lists: BuilderLists): Promise<{ text: string; details?: Record<string, unknown> }> {
  const json = (value: unknown) => ({ text: truncateResult(value) });
  switch (tool) {
    case "workflow_get":
      return json(builder.workflowForBuilder(workflowId));
    case "node_types_list":
      return json(builder.nodeTypesList(parsed(Category, params).category));
    case "node_type_get":
      return json(builder.nodeTypeGet(parsed(TypeName, params).type));
    case "agent_profiles_list": {
      const cwd = await lists.options.folderOrHome(parsed(Cwd, params).cwd);
      const trusted = lists.options.trust.decisionSync(cwd) === true;
      return json((lists.profiles?.list(cwd, trusted) ?? []).filter((profile) => profile.enabled).map((profile) => ({
        name: profile.name,
        displayName: profile.displayName,
        description: profile.description,
        scope: profile.scope,
        ...(profile.model ? { model: profile.model } : {}),
        ...(profile.thinking ? { thinking: profile.thinking } : {}),
        ...(profile.skills ? { skills: profile.skills } : {}),
        mcp: profile.mcp === "on",
        tools: profile.tools,
      })));
    }
    case "models_list":
      return json((await lists.models()).map((model) => ({
        model: `${model.provider}/${model.id}`,
        ...(model.name ? { name: model.name } : {}),
        reasoning: model.reasoning === true,
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(model.cost && (model.cost.input > 0 || model.cost.output > 0) ? { usdPerMillionTokens: { input: model.cost.input, output: model.cost.output } } : {}),
      })));
    case "skills_list": {
      const cwd = await lists.options.folderOrHome(parsed(Cwd, params).cwd);
      const skills = (await lists.skills?.(cwd).catch(() => [])) ?? [];
      return json(skills.map((skill) => ({ name: skill.name, ...(skill.description ? { description: skill.description } : {}) })));
    }
    case "mcp_servers_list":
      return json((await lists.options.mcpServerNames(parsed(Cwd, params).cwd)).map((name) => ({ name })));
    case "projects_list":
      return json((await lists.options.projectOptions()).map((option) => ({ name: option.name, path: option.value })));
    case "workflows_list":
      return json(builder.workflowsList());
    case "credentials_list":
      return json(builder.credentialsList());
    case "workflow_validate":
      return json(builder.validate(workflowId, parsed(Candidate, params).workflow));
    case "workflow_propose": {
      const input = parsed(Propose, params);
      const proposal = builder.propose(workflowId, {
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.workflow ? { workflow: input.workflow } : {}),
        ...(input.patch ? { patch: input.patch as never } : {}),
      });
      return { text: truncateResult(proposalReply(proposal)), details: { proposalId: proposal.id, issues: proposal.issues.length } };
    }
    case "workflow_test_run":
      throw new WorkflowError("invalid_parameter", "The test run is started on its own");
  }
}
