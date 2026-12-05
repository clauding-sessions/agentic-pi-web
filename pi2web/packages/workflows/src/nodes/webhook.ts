// Webhook trigger (07-triggers.md §4). The HTTP side (routing, limits, response modes) is
// ../triggers/webhook-router.ts; this module checks a request against the node's settings
// (webhook-checks.ts) and turns it into an item. Respond to Webhook is respond-to-webhook.ts.

import { maskHeaders } from "../credentials/mask.ts";
import type { NodeType } from "../node-types.ts";
import type { WebhookContext, WebhookOutcome, WebhookRequestData, WebhookResponse } from "../trigger-node-types.ts";
import type { BinaryRef, Item, Params } from "../types.ts";
import { constantTimeEqual, ipAllowed, json, list, verifyHmac } from "./webhook-checks.ts";

export const WEBHOOK_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
const INLINE_BINARY_MAX = 16 * 1024 * 1024;

const BOT_PATTERN = /bot|crawler|spider|slurp|facebookexternalhit|embedly|preview|discord|telegram|whatsapp|slack/i;

export interface WebhookOptions {
  rawBody: boolean;
  binaryPropertyName: string;
  allowedOrigins: string[];
  ipWhitelist: string[];
  ignoreBots: boolean;
  dedupeHeader: string;
  rateLimitPerMinute: number;
  maxBodyBytes: number;
}

export function webhookOptions(params: Params): WebhookOptions {
  const options = (params.options && typeof params.options === "object" && !Array.isArray(params.options) ? params.options : {}) as Record<string, unknown>;
  const number = (value: unknown, fallback: number, min: number, max: number) => {
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? Math.min(Math.max(parsed, min), max) : fallback;
  };
  return {
    rawBody: options.rawBody === true,
    binaryPropertyName: typeof options.binaryPropertyName === "string" && options.binaryPropertyName.trim() ? options.binaryPropertyName.trim() : "data",
    allowedOrigins: list(options.allowedOrigins),
    ipWhitelist: list(options.ipWhitelist),
    ignoreBots: options.ignoreBots === true,
    dedupeHeader: typeof options.dedupeHeader === "string" && options.dedupeHeader.trim() ? options.dedupeHeader.trim().toLowerCase() : "idempotency-key",
    rateLimitPerMinute: number(options.rateLimitPerMinute, 60, 1, 100_000),
    maxBodyBytes: number(options.maxBodyBytes, 16 * 1024 * 1024, 1024, 64 * 1024 * 1024),
  };
}

async function parseBody(request: WebhookRequestData, options: WebhookOptions): Promise<{ body: unknown; binary?: Record<string, BinaryRef> } | { reject: WebhookResponse }> {
  const contentType = (request.headers["content-type"] ?? "").toLowerCase();
  const raw = request.rawBody;
  if (options.rawBody) {
    return {
      body: {},
      binary: raw.length ? {
        [options.binaryPropertyName]: {
          id: "raw",
          mimeType: contentType.split(";")[0] || "application/octet-stream",
          fileSize: raw.length,
          ...(raw.length <= INLINE_BINARY_MAX ? { data: raw.toString("base64") } : {}),
        },
      } : undefined,
    };
  }
  if (raw.length === 0) return { body: {} };
  if (contentType.includes("application/json") || contentType.includes("+json")) {
    try {
      return { body: JSON.parse(raw.toString("utf8")) };
    } catch {
      return { reject: json(400, { message: "The body is no valid JSON" }) };
    }
  }
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const result: Record<string, string | string[]> = {};
    for (const [key, value] of new URLSearchParams(raw.toString("utf8"))) {
      const existing = result[key];
      result[key] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
    }
    return { body: result };
  }
  if (contentType.includes("multipart/form-data")) {
    try {
      const form = await new Response(new Uint8Array(raw), { headers: { "content-type": request.headers["content-type"] ?? "" } }).formData();
      const body: Record<string, unknown> = {};
      const binary: Record<string, BinaryRef> = {};
      let fileIndex = 0;
      for (const [key, value] of form.entries()) {
        if (typeof value === "string") {
          body[key] = value;
          continue;
        }
        const bytes = Buffer.from(await value.arrayBuffer());
        const name = fileIndex === 0 ? options.binaryPropertyName : `${options.binaryPropertyName}${fileIndex}`;
        fileIndex += 1;
        const extension = value.name.includes(".") ? value.name.split(".").pop() : undefined;
        binary[name] = {
          id: `upload-${fileIndex}`,
          fileName: value.name,
          mimeType: value.type || "application/octet-stream",
          fileSize: bytes.length,
          ...(extension ? { fileExtension: extension } : {}),
          data: bytes.toString("base64"),
        };
      }
      return { body, ...(fileIndex ? { binary } : {}) };
    } catch {
      return { reject: json(400, { message: "The multipart body could not be read" }) };
    }
  }
  return { body: raw.toString("utf8") };
}

/** Checks of the node itself, in spec order after method and size: IP list, bots, auth. */
export async function handleWebhookRequest(ctx: WebhookContext, request: WebhookRequestData): Promise<WebhookOutcome> {
  const params = { options: ctx.getNodeParameter("options", {}) } as Params;
  const options = webhookOptions(params);
  if (options.ipWhitelist.length && !ipAllowed(request.ip, options.ipWhitelist)) {
    return { reject: json(403, { message: "IP not allowed" }) };
  }
  if (options.ignoreBots && BOT_PATTERN.test(request.headers["user-agent"] ?? "")) {
    return { reject: json(200, { message: "Ignored a bot request" }) };
  }
  const authentication = ctx.getNodeParameter<string>("authentication", "none");
  const masked: string[] = [];
  if (authentication === "headerAuth") {
    const data = await ctx.getCredentials("httpHeaderAuth");
    const name = String(data.name ?? "").toLowerCase();
    const expected = String(data.value ?? "");
    if (!name || !expected) return { reject: json(500, { message: "The header credential is incomplete" }) };
    const received = request.headers[name];
    if (received === undefined) return { reject: json(401, { message: "Authorization required" }) };
    if (!constantTimeEqual(received, expected)) return { reject: json(403, { message: "Authorization failed" }) };
    masked.push(name);
  } else if (authentication === "basicAuth") {
    const data = await ctx.getCredentials("httpBasicAuth");
    const header = request.headers.authorization ?? "";
    if (!/^Basic\s/i.test(header)) return { reject: { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Webhook"' }, body: { message: "Authorization required" } } };
    const decoded = Buffer.from(header.replace(/^Basic\s+/i, ""), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    const user = separator === -1 ? decoded : decoded.slice(0, separator);
    const password = separator === -1 ? "" : decoded.slice(separator + 1);
    const ok = constantTimeEqual(user, String(data.user ?? "")) && constantTimeEqual(password, String(data.password ?? ""));
    if (!ok) return { reject: json(403, { message: "Authorization failed" }) };
  } else if (authentication === "hmac") {
    const data = await ctx.getCredentials("hmacAuth");
    const verified = verifyHmac(data, request);
    if ("reject" in verified) return { reject: verified.reject };
    masked.push(verified.header);
  }

  const parsed = await parseBody(request, options);
  if ("reject" in parsed) return { reject: parsed.reject };
  const item: Item = {
    json: {
      headers: maskHeaders(request.headers, masked),
      params: request.params,
      query: request.query,
      body: parsed.body as never,
      method: request.method,
      path: request.path,
      webhookUrl: request.webhookUrl,
      executionMode: request.executionMode,
    },
    ...(parsed.binary ? { binary: parsed.binary } : {}),
  };
  const dedupe = request.headers[options.dedupeHeader];
  return { items: [item], maskHeaders: masked, ...(dedupe ? { dedupeKey: `header:${dedupe}` } : {}) };
}

export function webhookMethods(params: Params): string[] {
  const raw = params.httpMethod;
  const methods = (Array.isArray(raw) ? raw : [raw ?? "POST"]).map((method) => String(method).toUpperCase()).filter((method) => (WEBHOOK_METHODS as readonly string[]).includes(method));
  return methods.length ? [...new Set(methods)] : ["POST"];
}

export const webhookTrigger: NodeType = {
  apiVersion: 1,
  name: "webhook",
  displayName: "Webhook",
  description: "Starts the workflow when a URL is called",
  icon: "builtin:webhook",
  group: ["trigger"],
  aliases: ["http", "api", "endpoint", "url", "callback"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "httpMethod",
      displayName: "HTTP method",
      type: "multiOptions",
      default: ["POST"],
      noDataExpression: true,
      options: WEBHOOK_METHODS.map((method) => ({ name: method, value: method })),
    },
    { name: "path", displayName: "Path", type: "string", default: "", noDataExpression: true, placeholder: "orders/:id", hint: "Empty: the node's webhook id. \":name\" segments become params" },
    {
      name: "authentication",
      displayName: "Authentication",
      type: "options",
      default: "none",
      noDataExpression: true,
      options: [
        { name: "None", value: "none" },
        { name: "Header Auth", value: "headerAuth" },
        { name: "Basic Auth", value: "basicAuth" },
        { name: "HMAC signature", value: "hmac" },
      ],
    },
    {
      name: "authenticationNotice",
      displayName: "Anyone who knows the URL can start this workflow.",
      type: "notice",
      default: "",
      displayOptions: { show: { authentication: ["none"] } },
    },
    {
      name: "responseMode",
      displayName: "Respond",
      type: "options",
      default: "onReceived",
      noDataExpression: true,
      options: [
        { name: "Immediately", value: "onReceived" },
        { name: "When the last node finishes", value: "lastNode" },
        { name: "Using a Respond to Webhook node", value: "responseNode" },
      ],
    },
    { name: "responseCode", displayName: "Response code", type: "number", default: 200, typeOptions: { minValue: 100, maxValue: 599 }, displayOptions: { show: { responseMode: ["onReceived", "lastNode"] } } },
    {
      name: "responseData",
      displayName: "Response data",
      type: "options",
      default: "firstEntryJson",
      options: [
        { name: "First entry JSON", value: "firstEntryJson" },
        { name: "All entries", value: "allEntries" },
        { name: "No data", value: "noData" },
      ],
      displayOptions: { show: { responseMode: ["lastNode"] } },
    },
    {
      name: "options",
      displayName: "Options",
      type: "collection",
      default: {},
      options: [
        { name: "rawBody", displayName: "Raw body", type: "boolean", default: true },
        { name: "binaryPropertyName", displayName: "Binary property", type: "string", default: "data" },
        { name: "allowedOrigins", displayName: "Allowed origins (CORS)", type: "string", default: "", placeholder: "https://example.com" },
        { name: "ipWhitelist", displayName: "IP allow-list (CIDR)", type: "string", default: "", placeholder: "10.0.0.0/8, 192.168.1.5" },
        { name: "ignoreBots", displayName: "Ignore bots", type: "boolean", default: true },
        { name: "dedupeHeader", displayName: "Idempotency header", type: "string", default: "Idempotency-Key" },
        { name: "rateLimitPerMinute", displayName: "Requests per minute", type: "number", default: 60, typeOptions: { minValue: 1 } },
        { name: "maxBodyBytes", displayName: "Max body size (bytes)", type: "number", default: 16 * 1024 * 1024, typeOptions: { minValue: 1024 } },
      ],
    },
  ],
  credentials: [
    { name: "httpHeaderAuth", required: true, displayOptions: { show: { authentication: ["headerAuth"] } } },
    { name: "httpBasicAuth", required: true, displayOptions: { show: { authentication: ["basicAuth"] } } },
    { name: "hmacAuth", required: true, displayOptions: { show: { authentication: ["hmac"] } } },
  ],
  trigger: {
    async manualTrigger() {
      return [{ json: { headers: {}, params: {}, query: {}, body: {}, method: "POST", path: "", webhookUrl: "", executionMode: "test" } }];
    },
  },
  webhook: {
    methods: webhookMethods,
    path(node, params) {
      const path = typeof params.path === "string" ? params.path.trim() : "";
      return path || node.webhookId || node.id;
    },
    responseMode(params) {
      return params.responseMode === "lastNode" || params.responseMode === "responseNode" ? params.responseMode : "onReceived";
    },
    handle: handleWebhookRequest,
  },
};
