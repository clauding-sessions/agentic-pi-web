// HTTP for workflow nodes (P7, 11 §3 `ctx.helpers.httpRequest`): query, JSON, form and
// multipart bodies, response parsing, timeouts, status errors. Credentials are applied in auth.ts
// before a request gets here; this module never sees which credential it was.

import { WorkflowError } from "../errors.ts";
import type { HttpRequestOptions, HttpResponse } from "../node-helper-types.ts";

/** What `fetch` and `Response` take as a body (the DOM name, without the DOM library). */
type BodyInit = NonNullable<ConstructorParameters<typeof Response>[0]>;

export const DEFAULT_HTTP_TIMEOUT_MS = 300_000;
/** Bodies larger than this fail instead of filling the run data. */
export const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

export function buildUrl(url: string, qs: HttpRequestOptions["qs"]): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new WorkflowError("invalid_parameter", `"${url}" is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new WorkflowError("invalid_parameter", `Only http and https URLs are supported, not ${parsed.protocol}`);
  for (const [key, value] of Object.entries(qs ?? {})) {
    if (value === undefined || value === null) continue;
    for (const entry of Array.isArray(value) ? value : [value]) parsed.searchParams.append(key, String(entry));
  }
  return parsed.toString();
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(headers).find((entry) => entry.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : headers[key];
}

function encodeBody(options: HttpRequestOptions, headers: Record<string, string>): BodyInit | undefined {
  if (options.form) {
    if (!headerValue(headers, "content-type")) headers["Content-Type"] = "application/x-www-form-urlencoded";
    return new URLSearchParams(options.form).toString();
  }
  if (options.formData) {
    const form = new FormData();
    for (const [key, value] of Object.entries(options.formData)) {
      if (typeof value === "string") form.append(key, value);
      else form.append(key, new Blob([new Uint8Array(value.data)], { type: value.mimeType ?? "application/octet-stream" }), value.fileName ?? key);
    }
    // fetch sets the multipart boundary itself.
    for (const key of Object.keys(headers)) if (key.toLowerCase() === "content-type") Reflect.deleteProperty(headers, key);
    return form;
  }
  const body = options.body;
  if (body === undefined || body === null) return undefined;
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) return new Uint8Array(body);
  if (typeof body === "string") return body;
  if (!headerValue(headers, "content-type")) headers["Content-Type"] = "application/json";
  return JSON.stringify(body);
}

async function readLimited(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_RESPONSE_BYTES) throw new WorkflowError("http_response_too_large", `The response is larger than ${MAX_RESPONSE_BYTES} bytes`);
  if (!response.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_RESPONSE_BYTES) throw new WorkflowError("http_response_too_large", `The response is larger than ${MAX_RESPONSE_BYTES} bytes`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function isTextType(contentType: string): boolean {
  return /^text\/|[/+](json|xml|javascript|x-www-form-urlencoded)\b|^application\/(xml|javascript|ecmascript)/i.test(contentType);
}

export function parseBody(bytes: Buffer, contentType: string, responseType: HttpRequestOptions["responseType"] = "auto"): unknown {
  if (responseType === "buffer") return bytes;
  const text = () => bytes.toString("utf8");
  if (responseType === "text") return text();
  if (responseType === "json") {
    if (bytes.length === 0) return null;
    try {
      return JSON.parse(text());
    } catch {
      throw new WorkflowError("http_invalid_json", "The response is not valid JSON");
    }
  }
  if (bytes.length === 0) return "";
  if (/[/+]json\b/i.test(contentType)) {
    try {
      return JSON.parse(text());
    } catch {
      return text();
    }
  }
  return isTextType(contentType) || !contentType ? text() : bytes;
}

function errorSnippet(body: unknown): string {
  if (Buffer.isBuffer(body)) return `${body.length} bytes`;
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/** Sends one request; `credential` must already be applied (and removed) by the caller. */
export async function performHttpRequest(options: HttpRequestOptions, signal?: AbortSignal): Promise<unknown> {
  const response = await sendHttpRequest(options, signal);
  return options.returnFullResponse ? response : response.body;
}

export async function sendHttpRequest(options: HttpRequestOptions, signal?: AbortSignal): Promise<HttpResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  const url = buildUrl(options.url, options.qs);
  const method = (options.method ?? "GET").toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : encodeBody(options, headers);
  const timeout = AbortSignal.timeout(Math.max(1, options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS));
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(url, { method, headers, ...(body !== undefined ? { body } : {}), redirect: options.followRedirects === false ? "manual" : "follow", signal: combined });
  } catch (error) {
    if (signal?.aborted) throw new WorkflowError("canceled", "The execution was canceled");
    if (timeout.aborted) throw new WorkflowError("http_timeout", `No answer from ${new URL(url).host} within ${Math.round((options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS) / 1000)} s`);
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    throw new WorkflowError("http_request_failed", `The request to ${new URL(url).host} failed: ${cause?.code ?? cause?.message ?? (error instanceof Error ? error.message : String(error))}`);
  }
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });
  const bytes = method === "HEAD" ? Buffer.alloc(0) : await readLimited(response);
  const parsed = parseBody(bytes, response.headers.get("content-type") ?? "", options.responseType);
  const result: HttpResponse = { statusCode: response.status, statusMessage: response.statusText, headers: responseHeaders, body: parsed };
  if (response.status >= 400 && !options.ignoreHttpStatusErrors) {
    throw new WorkflowError("http_error", `${response.status} ${response.statusText || "error"} from ${new URL(url).host}: ${errorSnippet(parsed)}`, { httpCode: response.status });
  }
  return result;
}
