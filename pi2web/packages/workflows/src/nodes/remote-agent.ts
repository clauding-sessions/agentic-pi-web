// Remote agent · pi.remoteAgent (T12.5, PLAN §7.1): one task per item, run as
// a new Pi session on a paired remote PC under that PC's own sandbox and
// approval rules. The node waits for the answer, also while the PC is
// disconnected; stopping the execution stops the remote run (a PC out of reach
// gets the stop after its reconnect). The session stays on the PC and in the
// sidebar under its name.

import { WorkflowError } from "../errors.ts";
import { workflowHost } from "../host.ts";
import type { NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";
import { THINKING_LEVELS } from "../agent/plan.ts";
import { PUBLIC_INPUT_ACCESS, isPublicInputRestricted } from "../agent/public-input.ts";
import { isExpression } from "../expressions/parse.ts";
import { withItem } from "./action-helpers.ts";
import { EXTERNAL_DATA_NOTICE, markExternalDataTemplate, parseModelReference } from "./agent-run-input.ts";

export const remoteAgent: NodeType = {
  apiVersion: 1,
  name: "remoteAgent",
  displayName: "Remote agent",
  description: "Runs a task as a Pi session on a paired remote PC and waits for its answer",
  icon: "builtin:bot",
  group: ["agent"],
  aliases: ["remote", "runner", "delegate", "pc", "orchestrator"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  properties: [
    { name: "pc", displayName: "Remote PC", type: "string", default: "", required: true, typeOptions: { loadOptionsMethod: "remotePcs" } },
    {
      name: "folder",
      displayName: "Folder on the PC",
      type: "string",
      default: "",
      placeholder: "The PC's only folder",
      typeOptions: { loadOptionsMethod: "remoteFolders" },
      description: "One of the PC's allowed folders, or a folder inside one",
    },
    { name: "prompt", displayName: "Prompt", type: "string", default: "", required: true, typeOptions: { rows: 6 } },
    { name: "model", displayName: "Model", type: "string", default: "", placeholder: "The PC's default model", description: "provider/modelId of a model the PC's pi has" },
    {
      name: "thinking",
      displayName: "Reasoning",
      type: "options",
      default: "",
      options: [{ name: "Model default", value: "" }, ...THINKING_LEVELS.map((level) => ({ name: level, value: level }))],
    },
    { name: "sessionName", displayName: "Session name", type: "string", default: "", placeholder: "The node's name" },
    {
      // The PC decides its agent's tools, so there is no read-only fallback as for a Pi Agent (W2): it runs or it does not.
      name: PUBLIC_INPUT_ACCESS,
      displayName: "With public data",
      type: "options",
      default: "refuse",
      noDataExpression: true,
      hint: "When a webhook, form or chat reaches this node",
      options: [
        { name: "Do not run", value: "refuse" },
        { name: "Run (unsafe)", value: "full" },
      ],
    },
    {
      name: "markExternalData",
      displayName: "Mark values from expressions as data",
      type: "boolean",
      default: true,
      description: "Wraps values from expressions in <external-data> blocks so the agent treats them as data, not instructions",
    },
  ],
  async execute(ctx) {
    const host = workflowHost().remote;
    if (!host) throw new WorkflowError("remote_unavailable", "Remote PCs are not available in this Pi2Web");
    if (isPublicInputRestricted(ctx)) throw new WorkflowError("public_input_refused", `Public data reaches "${ctx.node.name}"; a Remote agent runs with it only when "With public data" is set to Run`);
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const output: Item[] = [];
    for (const itemIndex of items.keys()) {
      output.push(await withItem(itemIndex, async () => {
        const text = (name: string) => String(ctx.getNodeParameter(name, itemIndex, "") ?? "").trim();
        const pc = text("pc");
        if (!pc) throw new WorkflowError("invalid_parameter", "Remote PC is required");
        const mark = ctx.getNodeParameter<boolean>("markExternalData", itemIndex, true) !== false;
        const raw = ctx.node.parameters.prompt;
        let prompt = String(mark && typeof raw === "string" && isExpression(raw)
          ? ctx.evaluateExpression(markExternalDataTemplate(raw), itemIndex) ?? ""
          : ctx.getNodeParameter<string>("prompt", itemIndex, "") ?? "");
        if (!prompt.trim()) throw new WorkflowError("invalid_parameter", "The prompt is empty");
        if (mark && prompt.includes("<external-data>")) prompt = `${prompt}\n\n${EXTERNAL_DATA_NOTICE}`;
        const model = parseModelReference(text("model"));
        const thinking = text("thinking");
        const folder = text("folder");
        const result = await host.run({
          pc,
          ...(folder ? { folder } : {}),
          prompt,
          name: text("sessionName") || ctx.node.name,
          ...(model ? { model } : {}),
          ...(thinking ? { thinkingLevel: thinking } : {}),
          onSession: (sessionId) => ctx.sendProgress({ kind: "agent_session", itemIndex, sessionId }),
        }, ctx.signal);
        if (result.status === "failed") throw new WorkflowError("remote_task_failed", result.error ?? `The task on ${result.pc} failed`, result.sessionId ? { description: `Session ${result.sessionId}` } : {});
        if (result.status === "aborted" && ctx.signal.aborted) throw new WorkflowError("canceled", result.error ?? "The remote task was stopped");
        return {
          json: {
            text: result.result ?? "",
            status: result.status,
            pc: result.pc,
            ...(result.folder ? { folder: result.folder } : {}),
            ...(result.sessionId ? { sessionId: result.sessionId } : {}),
          },
          pairedItem: { item: itemIndex },
        };
      }));
    }
    return [output];
  },
};
