// Small helpers every route uses: JSON bodies through a Zod schema, and short
// error answers. Internal error text never reaches the client (S11).
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { isJsonContentType } from "./request-guard.ts";

export function jsonError(c: Context, status: ContentfulStatusCode, message: string): Response {
  return c.json({ error: message }, status);
}

/** Throws a short, client-safe error that the central handler turns into JSON. */
export function fail(status: ContentfulStatusCode, message: string): never {
  throw new HTTPException(status, { message });
}

/** Refuses a body that is not declared as JSON (415), before anything reads it. */
export function requireJsonBody(c: Context): void {
  if (!isJsonContentType(c.req.header("content-type"))) fail(415, "Content-Type must be application/json");
}

/**
 * Reads a JSON body and validates it. Requiring a JSON content type also keeps
 * HTML forms out: a cross-site form cannot send `application/json`.
 */
export async function readJson<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  requireJsonBody(c);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    fail(400, "Invalid JSON");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".");
    fail(400, field ? `Invalid field: ${field}` : "Invalid request");
  }
  return parsed.data;
}

/** Validates query parameters the same way. */
export function readQuery<S extends z.ZodType>(c: Context, schema: S): z.infer<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".");
    fail(400, field ? `Invalid parameter: ${field}` : "Invalid request");
  }
  return parsed.data;
}

/** RFC 5987 percent-encoding: `encodeURIComponent` plus the characters it leaves alone that the header may not carry. */
function encodeHeaderValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * A `Content-Disposition` header naming `fileName`: an ASCII `filename` for
 * old clients (`fallback` when nothing printable is left) and the exact name
 * as UTF-8 in `filename*`.
 */
export function contentDisposition(disposition: "inline" | "attachment", fileName: string, fallback: string): string {
  const asciiName = fileName.replace(/[^\x20-\x7E]|["\\;\r\n]/g, "_") || fallback;
  return `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeHeaderValue(fileName)}`;
}
