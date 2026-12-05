// The helpers both node and trigger contexts offer: the logger and HTTP requests.
// Part of the plugin contract, frozen as apiVersion 1 (docs/specs/workflows/11-plugins.md): additions within
// apiVersion 1 are allowed, changes and removals need apiVersion 2. test/compat.ts fails the typecheck when it
// and Pi Web's own copy in packages/workflows/src/node-helper-types.ts drift apart.

export interface NodeLogger {
  debug(message: string, meta?: object): void;
  info(message: string, meta?: object): void;
  warn(message: string, meta?: object): void;
  error(message: string, meta?: object): void;
}

/** A request through `ctx.helpers.httpRequest` (11 §3, P7; additive in apiVersion 1). */
export interface HttpRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
  url: string;
  headers?: Record<string, string>;
  qs?: Record<string, string | number | boolean | (string | number | boolean)[]>;
  /** An object or array is sent as JSON; a string or Buffer as is. */
  body?: unknown;
  /** application/x-www-form-urlencoded */
  form?: Record<string, string>;
  /** multipart/form-data; files as { data, fileName?, mimeType? } */
  formData?: Record<string, string | { data: Buffer; fileName?: string; mimeType?: string }>;
  /** auto (default): JSON when the response says so, text for text types, else a Buffer. */
  responseType?: "auto" | "json" | "text" | "buffer";
  /** Resolve with { statusCode, statusMessage, headers, body } instead of the body. */
  returnFullResponse?: boolean;
  /** Resolve for 4xx/5xx too instead of failing with `http_error`. */
  ignoreHttpStatusErrors?: boolean;
  timeoutMs?: number;
  followRedirects?: boolean;
  /** A credential type the node declared: its values authenticate the request (never seen by the node). */
  credential?: string;
}

export interface HttpResponse {
  statusCode: number;
  statusMessage: string;
  headers: Record<string, string>;
  body: unknown;
}
