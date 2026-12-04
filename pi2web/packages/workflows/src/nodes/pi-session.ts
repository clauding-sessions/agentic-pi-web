// The Pi Session node (05 §4): reads, exports, renames, pins or archives a pi session through the
// server (host.sessions); the engine never opens session files itself.

import { WorkflowError } from "../errors.ts";
import { workflowHost } from "../host.ts";
import type { NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";
import { withItem } from "./action-helpers.ts";

export const piSessionNode: NodeType = {
  apiVersion: 1,
  name: "session",
  displayName: "Pi Session",
  description: "Renames, pins, archives a Pi session, or reads its stats and transcript, or exports it",
  icon: "builtin:chat",
  group: ["action"],
  aliases: ["session", "transcript", "archive"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  properties: [
    { name: "operation", displayName: "Operation", type: "options", default: "getStats", noDataExpression: true, options: [
      { name: "Get stats", value: "getStats" }, { name: "Get transcript (Markdown)", value: "getTranscript" }, { name: "Export Markdown file", value: "exportMarkdown" },
      { name: "Export HTML file", value: "exportHtml" },
      { name: "Rename", value: "rename" }, { name: "Pin", value: "pin" }, { name: "Unpin", value: "unpin" }, { name: "Archive", value: "archive" }, { name: "Unarchive", value: "unarchive" },
    ] },
    { name: "sessionId", displayName: "Session", type: "string", default: "={{ $agent.sessionId }}", typeOptions: { loadOptionsMethod: "sessions" } },
    { name: "name", displayName: "New name", type: "string", default: "", displayOptions: { show: { operation: ["rename"] } } },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const output: Item[] = [];
    const sessions = workflowHost().sessions;
    for (const [itemIndex, item] of items.entries()) {
      output.push(await withItem(itemIndex, async () => {
        if (!sessions) throw new WorkflowError("sessions_unavailable", "Pi sessions are not available on this server");
        const sessionId = String(ctx.getNodeParameter("sessionId", itemIndex, "") ?? "").trim();
        if (!sessionId) throw new WorkflowError("invalid_parameter", "The session is required");
        const operation = ctx.getNodeParameter<string>("operation", itemIndex, "getStats");
        switch (operation) {
          case "getStats":
            return { json: { sessionId, ...await sessions.stats(sessionId) }, pairedItem: { item: itemIndex } };
          case "getTranscript":
          case "exportMarkdown": {
            const { markdown, messageCount, omittedMessages } = await sessions.markdown(sessionId, { full: operation === "exportMarkdown" });
            if (operation === "getTranscript") return { json: { sessionId, markdown, messageCount, omittedMessages }, pairedItem: { item: itemIndex } };
            return { json: { sessionId, messageCount }, binary: { data: await ctx.helpers.prepareBinaryData(Buffer.from(markdown, "utf8"), `session-${sessionId}.md`, "text/markdown") }, pairedItem: { item: itemIndex } };
          }
          case "exportHtml": {
            const { html, fileName } = await sessions.exportHtml(sessionId);
            return { json: { sessionId }, binary: { data: await ctx.helpers.prepareBinaryData(Buffer.from(html, "utf8"), fileName, "text/html") }, pairedItem: { item: itemIndex } };
          }
          case "rename": {
            const name = String(ctx.getNodeParameter("name", itemIndex, "") ?? "").trim();
            if (!name) throw new WorkflowError("invalid_parameter", "The new name is required");
            await sessions.rename(sessionId, name);
            return { json: { ...item.json, sessionId, name }, pairedItem: { item: itemIndex } };
          }
          default: {
            const flag = operation === "pin" || operation === "unpin" ? { pinned: operation === "pin" } : { archived: operation === "archive" };
            await sessions.setUiState(sessionId, flag);
            return { json: { ...item.json, sessionId, ...flag }, pairedItem: { item: itemIndex } };
          }
        }
      }));
    }
    return [output];
  },
};
