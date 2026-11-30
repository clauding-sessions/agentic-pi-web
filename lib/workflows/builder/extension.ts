// [agentic-fork] builtin:workflow-builder (10-builder.md §2): the builder session's tools. Loaded
// only into a session with the workflow-builder entry (startRpcSession() reads it); the host
// module is reached lazily, so the session can open before the workflow service exists.

import { Type } from "typebox";
import { defineTool, type InlineExtension } from "@earendil-works/pi-coding-agent";

export const WORKFLOW_BUILDER_EXTENSION_NAME = "pi-web-workflow-builder";

type Host = typeof import("./host");

function host(): Promise<Host> {
  return import("./host");
}

function text(value: string, details?: Record<string, unknown>) {
  return { content: [{ type: "text" as const, text: value }], details: details as never };
}

function failed(error: unknown) {
  return text(`Error: ${error instanceof Error ? error.message : String(error)}`);
}

const cwdParameter = Type.Optional(Type.String({ description: "Project folder whose project profiles, skills or servers to include" }));

export function createWorkflowBuilderExtension(workflowId: string): InlineExtension {
  return {
    name: WORKFLOW_BUILDER_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      const json = async (value: unknown | Promise<unknown>) => text((await host()).truncateResult(await value));

      pi.registerTool(defineTool({
        name: "workflow_get",
        label: "Get workflow",
        description: "The workflow as it is in the editor now (unsaved edits included), its issues, and whether your last proposal was accepted or rejected.",
        parameters: Type.Object({}),
        async execute() {
          try {
          return json((await host()).workflowForBuilder(workflowId));
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "node_types_list",
        label: "List node types",
        description: "All node types: type, name, description, group (trigger, agent, subnode, flow, transform, action, core), ports.",
        parameters: Type.Object({ category: Type.Optional(Type.String({ description: "Only this group, e.g. trigger or subnode" })) }),
        async execute(_id, params) {
          try {
          return json((await host()).nodeTypesList(params.category));
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "node_type_get",
        label: "Get node type",
        description: "One node type with all its parameters (properties, defaults, options, displayOptions).",
        parameters: Type.Object({ type: Type.String({ description: "e.g. pi.agent or core.if" }) }),
        async execute(_id, params) {
          try {
          return json((await host()).nodeTypeGet(params.type));
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "agent_profiles_list",
        label: "List agent profiles",
        description: "The person's own agent profiles (Settings › Agents), usable as Pi Agent nodes and subagents.",
        parameters: Type.Object({ cwd: cwdParameter }),
        async execute(_id, params) {
          try {
          return json((await host()).agentProfilesList(params.cwd));
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "models_list",
        label: "List models",
        description: "Models with configured credentials, as provider/model, with reasoning support and price.",
        parameters: Type.Object({}),
        async execute() {
          try {
          return json((await host()).modelsList());
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "skills_list",
        label: "List skills",
        description: "Skills a session in the folder can load.",
        parameters: Type.Object({ cwd: cwdParameter }),
        async execute(_id, params) {
          try {
          return json((await host()).skillsList(params.cwd));
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "mcp_servers_list",
        label: "List MCP servers",
        description: "MCP servers configured in mcp.json (global, and the project's when trusted).",
        parameters: Type.Object({ cwd: cwdParameter }),
        async execute(_id, params) {
          try {
          return json((await host()).mcpServersList(params.cwd));
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "projects_list",
        label: "List projects",
        description: "Project folders Pi Web knows, newest first; a Pi Agent's cwd must be one of them.",
        parameters: Type.Object({}),
        async execute() {
          try {
          return json((await host()).projectsList());
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "workflows_list",
        label: "List workflows",
        description: "Other workflows; `callable` ones have an Execute Workflow Trigger (for Execute Workflow and Workflow Tool).",
        parameters: Type.Object({}),
        async execute() {
          try {
          return json((await host()).workflowsList());
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "credentials_list",
        label: "List credentials",
        description: "Credentials by id, name and type (never their values).",
        parameters: Type.Object({}),
        async execute() {
          try {
          return json((await host()).credentialsList());
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "workflow_validate",
        label: "Validate workflow",
        description: "Issues of a complete workflow, without proposing it.",
        parameters: Type.Object({ workflow: Type.Unsafe<Record<string, unknown>>({ type: "object" }) }),
        async execute(_id, params) {
          try {
          return json((await host()).validateForBuilder(workflowId, params.workflow));
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "workflow_propose",
        label: "Propose workflow",
        description: "Proposes a change, shown to the person on the canvas to accept or discard. Send `workflow` (complete) or `patch` (RFC 6902 JSON Patch against workflow_get's workflow). Replaces your previous proposal. Returns its id and issues.",
        parameters: Type.Object({
          summary: Type.String({ description: "One or two sentences for the person: what changes and why" }),
          workflow: Type.Optional(Type.Unsafe<Record<string, unknown>>({ type: "object" })),
          patch: Type.Optional(Type.Array(Type.Unsafe<Record<string, unknown>>({ type: "object", properties: { op: { type: "string" }, path: { type: "string" }, from: { type: "string" }, value: {} }, required: ["op", "path"] }))),
        }),
        async execute(_id, params) {
          try {
          const builder = await host();
          const proposal = await builder.propose(workflowId, { summary: params.summary, ...(params.workflow ? { workflow: params.workflow } : {}), ...(params.patch ? { patch: params.patch as never } : {}) });
          return text(builder.truncateResult(builder.proposalReply(proposal)), { proposalId: proposal.id, issues: proposal.issues.length });
          } catch (error) {
            return failed(error);
          }
        },
      }));
      pi.registerTool(defineTool({
        name: "workflow_test_run",
        label: "Test-run proposal",
        description: "Runs the open proposal once as a test. Agent nodes and nodes with side effects only simulate (dry run, free). `realAgents: true` runs them for real after the person confirms. Returns per node the status, item counts, the first items and errors.",
        parameters: Type.Object({
          proposalId: Type.String(),
          startItems: Type.Optional(Type.Array(Type.Unsafe<Record<string, unknown>>({ type: "object" }), { description: "JSON of the trigger's items; default: an example item of the trigger type" })),
          realAgents: Type.Optional(Type.Boolean({ default: false })),
        }),
        async execute(_id, params, signal, _onUpdate, ctx) {
          try {
          const builder = await host();
          let realRun = false;
          if (params.realAgents) {
            if (!ctx.hasUI) return text("A real test run needs the person's confirmation, and no one can answer here. Run a dry run instead.");
            const proposal = builder.getProposal(workflowId);
            const agents = proposal?.workflow.nodes.filter((node) => node.type === "pi.agent" && !node.disabled).length ?? 0;
            realRun = await ctx.ui.confirm(
              "Run the test for real?",
              `${agents} agent node${agents === 1 ? "" : "s"} will start real sessions and cost model usage; commands, file and git changes, code and notifications run too.`,
            );
            if (!realRun) return text("The person declined the real test run. A dry run costs nothing.");
          }
          return json(builder.testRunProposal(workflowId, { proposalId: params.proposalId, ...(params.startItems ? { startItems: params.startItems } : {}), realRun }, signal));
          } catch (error) {
            return failed(error);
          }
        },
      }));
    },
  };
}
