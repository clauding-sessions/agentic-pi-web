// Webhook trigger and Respond to Webhook (07-triggers.md §4, 05-core-nodes.md).
// The HTTP side (routing, limits, response modes) is lib/workflows/triggers/webhook-router.ts;
// this module checks a request against the node's settings and turns it into an item.

import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { hmacSettings } from "../credentials/types.ts";
import { maskHeaders } from "../credentials/mask.ts";
import { WorkflowError } from "../errors.ts";
import type { NodeType, WebhookContext, WebhookOutcome, WebhookRequestData, WebhookResponse } from "../node-types.ts";
import type { BinaryRef, Item, Params } from "../types.ts";

export const WEBHOOK_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
const INLINE_BINARY_MAX = 16 * 1024 * 1024;
const STRIPE_TOLERANCE_S = 300;
const BOT_PATTERN = /bot|crawler|spider|slurp|facebookexternalhit|embedly|preview|discord|telegram|whatsapp|slack/i;

export function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  const [a = 0, b = 0, c = 0, d = 0] = parts;
  return ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
}

function expandIpv6(ip: string): number[] | null {
  const [head = "", tail] = ip.split("::");
  const parse = (part: string) => (part ? part.split(":").map((group) => parseInt(group, 16)) : []);
  const left = parse(head);
  const right = tail === undefined ? [] : parse(tail);
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (tail === undefined && missing !== 0)) return null;
  const groups = [...left, ...Array(missing).fill(0), ...right];
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff) ? groups : null;
}

/** Whether `ip` lies in one of the CIDR ranges (or equals one of the addresses). */
export function ipAllowed(ip: string, list: readonly string[]): boolean {
  const address = ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  for (const raw of list) {
    const [range, bitsText] = raw.trim().split("/");
    if (!range) continue;
    if (isIP(range) === 4 && isIP(address) === 4) {
      const bits = bitsText === undefined ? 32 : Number(bitsText);
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      const rangeNumber = ipv4ToNumber(range);
      const addressNumber = ipv4ToNumber(address);
      if (rangeNumber === null || addressNumber === null) continue;
      if (((rangeNumber & mask) >>> 0) === ((addressNumber & mask) >>> 0)) return true;
    } else if (isIP(range) === 6 && isIP(address) === 6) {
      const bits = bitsText === undefined ? 128 : Number(bitsText);
      const a = expandIpv6(range);
      const b = expandIpv6(address);
      if (!a || !b) continue;
      let matched = true;
      for (let bit = 0; bit < bits && matched; bit += 16) {
        const take = Math.min(16, bits - bit);
        const mask = (0xffff << (16 - take)) & 0xffff;
        matched = ((a[bit / 16] ?? 0) & mask) === ((b[bit / 16] ?? 0) & mask);
      }
      if (matched) return true;
    }
  }
  return false;
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((entry) => entry.trim()).filter(Boolean);
  return String(value ?? "").split(/[\s,]+/).map((entry) => entry.trim()).filter(Boolean);
}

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

function json(status: number, body: unknown): WebhookResponse {
  return { status, body };
}

/** Verifies a body signature; returns the header to mask, or a rejection. */
export function verifyHmac(data: Record<string, unknown>, request: Pick<WebhookRequestData, "headers" | "rawBody">, now = Date.now()): { header: string } | { reject: WebhookResponse } {
  const settings = hmacSettings(data);
  if (!settings.secret) return { reject: json(500, { message: "The HMAC credential has no secret" }) };
  const received = request.headers[settings.header];
  if (!received) return { reject: json(401, { message: `Missing ${settings.header} header` }) };
  if (settings.stripe) {
    const parts = Object.fromEntries(received.split(",").map((part) => part.split("=").map((piece) => piece.trim())).filter((pair) => pair.length === 2)) as Record<string, string>;
    const timestamp = Number(parts.t);
    const signature = parts.v1;
    if (!Number.isFinite(timestamp) || !signature) return { reject: json(401, { message: "Malformed Stripe-Signature" }) };
    if (Math.abs(now / 1000 - timestamp) > STRIPE_TOLERANCE_S) return { reject: json(401, { message: "Signature timestamp outside the tolerance" }) };
    const expected = createHmac("sha256", settings.secret).update(`${parts.t}.`).update(request.rawBody).digest("hex");
    return constantTimeEqual(expected, signature) ? { header: settings.header } : { reject: json(403, { message: "Invalid signature" }) };
  }
  const expected = settings.prefix + createHmac(settings.algorithm, settings.secret).update(request.rawBody).digest(settings.encoding);
  return constantTimeEqual(expected, received.trim()) ? { header: settings.header } : { reject: json(403, { message: "Invalid signature" }) };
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
