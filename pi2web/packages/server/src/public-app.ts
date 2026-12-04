// The public listener (W1, PLAN §3): webhooks, hosted forms and chats and their resumes, on a port
// of their own. It knows no login, no session cookie and no admin route: whoever reaches the port
// reaches only what a module registers here, each route with its own auth and limits. Callers are
// other services and visitors of a form, so there is no Host or Origin check either; the admin
// UI's request guard stays on the admin port.
//
// The admin cookie is scoped to the host, not the port, so a browser sends it here too. Every
// request loses its Cookie header before a route sees it: no workflow can read or store it.
import { Hono } from "hono";
import type { P2wModule, ServerContext } from "./app.ts";

export type PublicApp = Hono;

/** For answers that set no policy themselves: nothing they render may reach out or keep state. */
export const PUBLIC_DEFAULT_CSP = "sandbox allow-scripts allow-forms allow-popups allow-downloads; base-uri 'none'";

export function hasPublicRoutes(modules: readonly P2wModule[]): boolean {
  return modules.some((module) => module.publicRoutes);
}

export function createPublicApp(ctx: ServerContext, modules: readonly P2wModule[]): { fetch(request: Request): Promise<Response> } {
  const app = new Hono();
  app.use(async (c, next) => {
    await next();
    // A fresh Response: a route's own may have immutable headers (Response.redirect).
    c.res = new Response(c.res.body, c.res);
    const headers = c.res.headers;
    if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", PUBLIC_DEFAULT_CSP);
    if (!headers.has("X-Content-Type-Options")) headers.set("X-Content-Type-Options", "nosniff");
    if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
    if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  });
  for (const module of modules) module.publicRoutes?.(app, ctx);
  app.notFound((c) => c.text("Not found", 404));
  app.onError((error, c) => {
    ctx.log.error(`public ${c.req.method} ${c.req.path} failed`, error);
    return c.text("Internal error", 500);
  });
  return { fetch: async (request) => app.fetch(withoutCookies(request)) };
}

/** The request without Cookie; everything else (Authorization for a webhook's own auth) stays. */
export function withoutCookies(request: Request): Request {
  if (!request.headers.has("cookie")) return request;
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  const init: RequestInit & { duplex?: "half" } = { method: request.method, headers, signal: request.signal };
  if (request.body) {
    init.body = request.body;
    init.duplex = "half";
  }
  return new Request(request.url, init);
}

/**
 * The base URL of public links when no public URL is configured: the listener's own address. A
 * wildcard bind names the host the admin page was opened with (`requestHost`), else loopback.
 */
export function publicListenerUrl(address: { host: string; port: number }, requestHost?: string): string {
  const wildcard = address.host === "0.0.0.0" || address.host === "::";
  const host = wildcard ? requestHostname(requestHost) ?? "127.0.0.1" : address.host.replace(/^\[|\]$/g, "");
  const bracketed = host.includes(":") ? `[${host}]` : host;
  return `http://${bracketed}:${address.port}`;
}

function requestHostname(value: string | undefined): string | undefined {
  if (!value || /[\s/@\\?#]/.test(value)) return undefined;
  try {
    const hostname = new URL(`http://${value}`).hostname;
    return hostname.replace(/^\[|\]$/g, "") || undefined;
  } catch {
    return undefined;
  }
}
