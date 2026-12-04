// Pi Notify (05-core-nodes.md): web push to every registered device, once per
// node run (not per item).

import { workflowHost } from "../host.ts";
import type { NodeType } from "../node-types.ts";

export const piNotify: NodeType = {
  apiVersion: 1,
  name: "notify",
  displayName: "Pi Notify",
  description: "Sends a push notification to your devices",
  icon: "builtin:bell",
  group: ["action"],
  aliases: ["push", "notification", "alert", "message"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    { name: "title", displayName: "Title", type: "string", default: "" , placeholder: "The workflow's name" },
    { name: "body", displayName: "Message", type: "string", default: "", typeOptions: { rows: 3 } },
    { name: "url", displayName: "Link", type: "string", default: "", placeholder: "The execution" },
    {
      name: "urgency",
      displayName: "Urgency",
      type: "options",
      default: "normal",
      options: [
        { name: "Normal", value: "normal" },
        { name: "High", value: "high" },
      ],
    },
  ],
  sideEffects: true,
  async execute(ctx) {
    const items = ctx.getInputData();
    const title = String(ctx.getNodeParameter("title", 0, "") || ctx.workflow.name);
    let body = String(ctx.getNodeParameter("body", 0, ""));
    if (items.length > 1) body = `${body}${body ? " " : ""}(+${items.length - 1})`;
    const url = String(ctx.getNodeParameter("url", 0, "") || `/workflows/${encodeURIComponent(ctx.workflow.id)}/executions/${encodeURIComponent(ctx.execution.id)}`);
    const { notify } = workflowHost();
    const delivered = notify ? await notify({ title, body, url, tag: `pi-workflow:${ctx.workflow.id}:${ctx.execution.id}:${ctx.node.name}` }) : 0;
    if (delivered === 0) ctx.addHint("No device receives push notifications yet (enable them in Pi2Web's settings)", "info");
    return [items];
  },
};
