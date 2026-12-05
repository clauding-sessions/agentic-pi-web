// The browser's calls to Pi2Web's /api, in one place: every other file of the
// web app asks the services in lib/api/ and never calls `fetch` itself
// (docs/architecture.md). These helpers read the answers the same way
// everywhere.

/**
 * A refused /api call: the status, the route's `error` (or `HTTP <status>`)
 * and the whole JSON body. Its name stays "Error": pages show `String(error)`.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** The route's `error` text of a JSON body, if it has one. */
export function errorText(body: unknown): string | undefined {
  const error = body !== null && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  return typeof error === "string" && error ? error : undefined;
}

/**
 * The JSON answer of a route. Throws the `error` the route answered with, or
 * `HTTP <status>` when the answer is not OK or not JSON (a proxy's HTML error
 * page, say), so a caller never shows a JSON parser's message.
 */
export async function readJsonOrThrow<T>(response: Pick<Response, "ok" | "status" | "json">): Promise<T> {
  let data: unknown;
  try {
    data = await response.json();
  } catch (cause) {
    // Only a body that is not JSON becomes the status: an abort or a dropped
    // connection keeps its own error, so a caller still recognises an AbortError.
    if (!(cause instanceof SyntaxError)) throw cause;
    throw new Error(`HTTP ${response.status}`, { cause });
  }
  const error = errorText(data);
  if (error) throw new Error(error);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return data as T;
}

/** `<failure> (HTTP <status>)`, or `HTTP <status>` without `failure`. */
function failureText(status: number, failure: string | undefined): string {
  return failure ? `${failure} (HTTP ${status})` : `HTTP ${status}`;
}

/**
 * The JSON answer of an OK response; a refusal becomes an `ApiError` with the
 * route's body. Unlike `readJsonOrThrow`, an OK answer is taken as it is, even
 * when it carries an `error` field. A refusal without an `error`, or an
 * answer that is not JSON, reads as `failureText`.
 */
export async function readOkJson<T>(response: Response, failure?: string): Promise<T> {
  if (!response.ok) {
    const body: unknown = await response.json().catch((cause: unknown) => {
      if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
      return null;
    });
    throw new ApiError(response.status, errorText(body) ?? failureText(response.status, failure), body);
  }
  try {
    return await response.json() as T;
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    throw new ApiError(response.status, failureText(response.status, failure), null);
  }
}

/** Resolves for an OK response without reading its body; a refusal is an `ApiError` as in `readOkJson`. */
export async function ensureOk(response: Response, failure?: string): Promise<void> {
  if (!response.ok) await readOkJson<never>(response, failure);
}

/** A response's status and JSON body, refused or not. */
export interface ApiAnswer<T> {
  ok: boolean;
  status: number;
  /** The JSON body; `{}` when it is none. */
  data: T;
}

/** For callers that read a refusal's own fields (`code`, `dirty`, …) as well as a success's. */
export async function readAnswer<T extends object>(response: Response): Promise<ApiAnswer<Partial<T> & { error?: string; code?: string }>> {
  const data = await response.json().catch((cause: unknown) => {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    return {};
  }) as Partial<T> & { error?: string; code?: string };
  return { ok: response.ok, status: response.status, data: data ?? {} };
}

/** A request with a JSON body. */
export function jsonRequest(method: "POST" | "PUT" | "PATCH" | "DELETE", body: unknown, init: RequestInit = {}): RequestInit {
  return { ...init, method, headers: { "Content-Type": "application/json", ...(init.headers ?? {}) }, body: JSON.stringify(body) };
}

/** A path segment, encoded. */
export const seg = (value: string) => encodeURIComponent(value);
