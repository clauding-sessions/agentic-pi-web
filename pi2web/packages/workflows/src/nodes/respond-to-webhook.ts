// Respond to Webhook (05-core-nodes.md): the reply a webhook with responseMode `responseNode`
// sends, from the items, a text, JSON, a binary or a redirect.
import { WorkflowError } from "../errors.ts";
import type { NodeType } from "../node-types.ts";

function headerEntries(value: unknown): { name: string; value: string }[] {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const entries = Array.isArray(record.entries) ? record.entries : [];
  return entries
    .map((entry) => (entry && typeof entry === "object" ? entry as Record<string, unknown> : {}))
    .filter((entry) => typeof entry.name === "string" && entry.name.trim())
    .map((entry) => ({ name: String(entry.name).trim(), value: String(entry.value ?? "") }));
}

export const respondToWebhook: NodeType = {
  apiVersion: 1,
  name: "respondToWebhook",
  displayName: "Respond to Webhook",
  description: "Sends the answer of a webhook call",
  icon: "builtin:reply",
  group: ["action"],
  aliases: ["response", "reply", "http response"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "respondWith",
      displayName: "Respond with",
      type: "options",
      default: "firstIncomingItem",
      options: [
        { name: "First incoming item", value: "firstIncomingItem" },
        { name: "All incoming items", value: "allIncomingItems" },
        { name: "JSON", value: "json" },
        { name: "Text", value: "text" },
        { name: "Binary file", value: "binary" },
        { name: "Redirect", value: "redirect" },
        { name: "No data", value: "noData" },
      ],
    },
    { name: "responseBody", displayName: "Response body", type: "json", default: "{\n  \"ok\": true\n}", displayOptions: { show: { respondWith: ["json"] } } },
    { name: "responseText", displayName: "Response text", type: "string", default: "", typeOptions: { rows: 4 }, displayOptions: { show: { respondWith: ["text"] } } },
    { name: "redirectURL", displayName: "Redirect URL", type: "string", default: "", required: true, displayOptions: { show: { respondWith: ["redirect"] } } },
    { name: "binaryPropertyName", displayName: "Binary property", type: "string", default: "data", displayOptions: { show: { respondWith: ["binary"] } } },
    {
      name: "options",
      displayName: "Options",
      type: "collection",
      default: {},
      options: [
        { name: "responseCode", displayName: "Response code", type: "number", default: 200, typeOptions: { minValue: 100, maxValue: 599 } },
        {
          name: "responseHeaders",
          displayName: "Response headers",
          type: "fixedCollection",
          typeOptions: { multipleValues: true },
          default: {},
          options: [{
            name: "entries",
            displayName: "Header",
            type: "collection",
            default: {},
            options: [
              { name: "name", displayName: "Name", type: "string", default: "" },
              { name: "value", displayName: "Value", type: "string", default: "" },
            ],
          }],
        },
        { name: "responseKey", displayName: "Put response in field", type: "string", default: "" },
      ],
    },
  ],
  async execute(ctx) {
    const items = ctx.getInputData();
    const respondWith = ctx.getNodeParameter<string>("respondWith", 0, "firstIncomingItem");
    const options = ctx.getNodeParameter<Record<string, unknown>>("options", 0, {}) ?? {};
    const status = Number(options.responseCode ?? (respondWith === "redirect" ? 307 : 200));
    const headers: Record<string, string> = Object.fromEntries(headerEntries(options.responseHeaders).map((entry) => [entry.name, entry.value]));
    const responseKey = typeof options.responseKey === "string" && options.responseKey.trim() ? options.responseKey.trim() : "";
    const wrap = (value: unknown) => (responseKey ? { [responseKey]: value } : value);
    let body: unknown;
    switch (respondWith) {
      case "allIncomingItems":
        body = wrap(items.map((item) => item.json));
        break;
      case "json": {
        const raw = ctx.getNodeParameter<unknown>("responseBody", 0, {});
        if (typeof raw === "string") {
          try {
            body = wrap(JSON.parse(raw));
          } catch {
            throw new WorkflowError("invalid_parameter", "Response body is no valid JSON");
          }
        } else {
          body = wrap(raw);
        }
        break;
      }
      case "text":
        body = String(ctx.getNodeParameter("responseText", 0, ""));
        headers["Content-Type"] ??= "text/plain; charset=utf-8";
        break;
      case "binary": {
        const property = ctx.getNodeParameter<string>("binaryPropertyName", 0, "data");
        const binary = items[0]?.binary?.[property];
        if (!binary?.data) throw new WorkflowError("invalid_parameter", `The first item has no binary "${property}"`);
        body = Buffer.from(binary.data, "base64");
        headers["Content-Type"] ??= binary.mimeType;
        break;
      }
      case "redirect":
        headers.Location = String(ctx.getNodeParameter("redirectURL", 0, ""));
        body = undefined;
        break;
      case "noData":
        body = undefined;
        break;
      default:
        body = wrap(items[0]?.json ?? {});
    }
    const sent = ctx.sendWebhookResponse({ status: Number.isFinite(status) ? status : 200, headers, ...(body !== undefined ? { body } : {}) });
    if (!sent) ctx.addHint("No webhook waits for this response (respond mode must be \"Using a Respond to Webhook node\"), or one was sent already", "warning");
    return [items];
  },
};
