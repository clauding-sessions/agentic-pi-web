// The HTTP app. Every request passes one chain, in this order:
// request guard (Host, Origin) → authentication → body limit → route.
// Security headers are added on the way out. Modules add routes with one
// line in modules.ts and never see an unauthenticated request.
import type { RemoteSessionHost, RemoteTasks } from "./remote-host.ts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { RpcExitError } from "@pi2web/pi-rpc";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { SESSION_COOKIE, SESSION_MAX_AGE_S, retryAfterSeconds, type AuthThrottle, type Authenticator } from "./auth.ts";
import type { Config } from "./config.ts";
import { buildDebugSnapshot } from "./debug.ts";
import type { DebugRegistry } from "./debug-registry.ts";
import { apiHeaders, pageCsp, pageHeaders } from "./headers.ts";
import { jsonError, readJson, readQuery } from "./http.ts";
import type { PiCheck } from "@pi2web/pi-rpc";
import type { ProcessManager } from "./processes.ts";
import { ProcessError } from "./process-errors.ts";
import type { PublicApp } from "./public-app.ts";
import { guard } from "./request-guard.ts";
import { ServiceError, serviceErrorStatus } from "./service-error.ts";
import { ClientError } from "@pi2web/shared/client-error";
import { isApiPath } from "@pi2web/shared/api-path";
import { PLACEHOLDER_HTML, indexFile, inlineScriptHashes, readStatic } from "./static.ts";

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, error?: unknown): void;
}

export interface ServerContext {
  config: Config;
  auth: Authenticator;
  throttle: AuthThrottle;
  log: Logger;
  /** Result of the startup check; the UI shows its message when pi is unusable. */
  pi: PiCheck;
  processes: ProcessManager;
  /** Open streams and what modules report, for the Debug panel (debug-registry.ts). */
  debug: DebugRegistry;
  version: string;
  /** Where the public listener listens, once it does (W1); undefined while it is off. */
  publicAddress?: { host: string; port: number };
  /** Sessions on paired remote PCs (modules/remote, T12.4); set once that module registered. */
  remote?: RemoteSessionHost;
  /** Tasks delegated to paired remote PCs (modules/remote, T12.5); set once that module registered. */
  remoteTasks?: RemoteTasks;
}

/** `authenticated`: whether the caller logged in; set on every request, and the one thing a module's public API path may vary by. */
export type AppEnv = { Variables: { ctx: ServerContext; authenticated: boolean } };
export type App = Hono<AppEnv>;

export interface P2wModule {
  name: string;
  /** Larger request bodies for specific API paths (uploads); the default is 1 MiB. */
  bodyLimits?: { path: RegExp; maxBytes: number }[];
  /** Paths a user may open from an opaque-origin page (see request-guard.ts). */
  navigationPaths?: RegExp[];
  /**
   * Exact API paths reachable without login (a health check). The route sees
   * `c.get("authenticated")` and must answer an anonymous caller tersely.
   */
  publicApiPaths?: string[];
  routes(app: App, ctx: ServerContext): void;
  /** Routes of the public listener (its own port, no login, no cookies; see public-app.ts). */
  publicRoutes?(app: PublicApp, ctx: ServerContext): void;
  /** Called once the server listens: background work that runs without a request (workflow triggers). */
  start?(): Promise<void>;
  /** Called once when the server stops, before the pi processes stop. */
  close?(): Promise<void>;
}

const DEFAULT_BODY_LIMIT = 1024 * 1024;
/** Reachable without login: the login page and what it needs to render. */
const PUBLIC_PAGE = /^\/(login|manifest\.webmanifest|sw\.js|favicon\.ico|icons\/.+|assets\/.+)$/;
const PUBLIC_API = new Set(["/api/web-auth", "/api/health"]);

const isSecure = (c: Context) =>
  new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() === "https";

export function createApp(ctx: ServerContext, modules: readonly P2wModule[]): App {
  const app = new Hono<AppEnv>();
  const navigationPaths = modules.flatMap((m) => m.navigationPaths ?? []);
  const bodyLimits = modules.flatMap((m) => m.bodyLimits ?? []);
  const publicApi = new Set([...PUBLIC_API, ...modules.flatMap((m) => m.publicApiPaths ?? [])]);

  // Outermost, so refusals get the headers too.
  app.use(async (c, next) => {
    await next();
    // Routes may set their own CSP (exports, previews); the rest get ours.
    const headers = isApiPath(c.req.path) ? apiHeaders() : pageHeaders({ frameAncestors: ctx.config.frameAncestors });
    for (const [name, value] of headers) {
      if (name === "Content-Security-Policy" && c.res.headers.has(name)) continue;
      c.res.headers.set(name, value);
    }
  });

  app.use(async (c, next) => {
    c.set("ctx", ctx);
    const verdict = guard(
      { method: c.req.method, url: c.req.url, header: (name) => c.req.header(name) },
      { allowedHosts: ctx.config.allowedHosts, navigationPaths },
    );
    if (verdict === "bad-host") return c.text("Untrusted host", 403);
    if (verdict === "cross-origin") return jsonError(c, 403, "Cross-origin request refused");
    return next();
  });

  app.use(async (c, next) => {
    const path = c.req.path;
    const authenticated = !ctx.auth.enabled || ctx.auth.verifySession(getCookie(c, SESSION_COOKIE));
    c.set("authenticated", authenticated);
    // A public path never reads Basic credentials: it would be an unthrottled guessing oracle.
    if (authenticated || publicApi.has(path) || (!isApiPath(path) && PUBLIC_PAGE.test(path))) return next();

    const token = !isApiPath(path) && c.req.method === "GET" ? c.req.query("token") : undefined;
    if (token !== undefined) return tokenLogin(c, ctx, token);

    const authorization = isApiPath(path) ? c.req.header("authorization") : undefined;
    if (authorization && /^Basic\s/i.test(authorization)) {
      // Every Basic header is a guess, so it shares the login throttle. While
      // blocked even the right credential is refused, or the answer would leak.
      const retryAfterMs = ctx.throttle.retryAfterMs();
      if (retryAfterMs > 0) return tooManyAttempts(c, retryAfterMs);
      if (ctx.auth.checkBasic(authorization)) {
        c.set("authenticated", true);
        return next();
      }
      ctx.throttle.recordFailure();
    }
    if (isApiPath(path)) {
      c.header("WWW-Authenticate", 'Basic realm="Pi2Web", charset="UTF-8"');
      return jsonError(c, 401, "Authentication required");
    }
    const url = new URL(c.req.url);
    const nextPath = url.pathname === "/" && !url.search ? "" : `?next=${encodeURIComponent(url.pathname + url.search)}`;
    return c.redirect(`/login${nextPath}`, 302);
  });

  app.use("/api/*", async (c, next) => {
    const custom = bodyLimits.find((limit) => limit.path.test(c.req.path));
    const limit = bodyLimit({
      maxSize: custom?.maxBytes ?? DEFAULT_BODY_LIMIT,
      onError: (c) => jsonError(c, 413, "Request body too large"),
    });
    return limit(c, next);
  });

  authRoutes(app, ctx);
  app.get("/api/health", (c) => c.json({ ok: true }));
  app.get("/api/status", (c) =>
    c.json({
      version: ctx.version,
      pi: ctx.pi.ok ? { ok: true, version: ctx.pi.version } : { ok: false, message: ctx.pi.message },
    }),
  );
  // The Debug panel's read-only snapshot (debug.ts).
  app.get("/api/agent/debug", (c) => {
    const { session } = readQuery(c, z.object({ session: z.string().min(1).max(200).optional() }));
    return c.json(buildDebugSnapshot(ctx, session ?? null));
  });
  for (const module of modules) module.routes(app, ctx);

  app.all("/api/*", (c) => jsonError(c, 404, "Not found"));
  app.get("/manifest.webmanifest", (c) => {
    c.header("Content-Type", "application/manifest+json");
    c.header("Cache-Control", "no-cache");
    return c.body(JSON.stringify(webManifest(ctx.config.appName)));
  });
  app.get("*", (c) => serveSpa(c, ctx));

  app.onError((error, c) => {
    // A route may attach a complete answer (extra fields such as `code`).
    if (error instanceof HTTPException) {
      return error.res ? error.getResponse() : jsonError(c, error.status, error.message || "Request failed");
    }
    if (error instanceof ProcessError) return jsonError(c, error.status, error.message);
    if (error instanceof ClientError) return jsonError(c, error.status, error.message);
    if (error instanceof ServiceError) return c.json({ ...error.details, error: error.message }, serviceErrorStatus(error));
    // pi ended while it worked on the request: stopped, reloaded, or crashed.
    if (error instanceof RpcExitError) return jsonError(c, 503, "The session's pi stopped.");
    ctx.log.error(`${c.req.method} ${c.req.path} failed`, error);
    return jsonError(c, 500, "Internal error");
  });
  app.notFound((c) => (isApiPath(c.req.path) ? jsonError(c, 404, "Not found") : c.text("Not found", 404)));
  return app;
}

function authRoutes(app: App, ctx: ServerContext): void {
  app.get("/api/web-auth", (c) => {
    c.header("Cache-Control", "no-store");
    const authenticated = !ctx.auth.enabled || ctx.auth.verifySession(getCookie(c, SESSION_COOKIE));
    return c.json({ enabled: ctx.auth.enabled, mode: ctx.config.auth, authenticated });
  });

  app.post("/api/web-auth", async (c) => {
    if (!ctx.auth.enabled) return jsonError(c, 404, "Authentication is disabled");
    const { password } = await readJson(c, z.object({ password: z.string().max(4096) }));
    const retryAfterMs = ctx.throttle.retryAfterMs();
    if (retryAfterMs > 0) return tooManyAttempts(c, retryAfterMs);
    if (!ctx.auth.checkCredential(password)) {
      ctx.throttle.recordFailure();
      return jsonError(c, 401, ctx.config.auth === "token" ? "Wrong access token" : "Wrong password");
    }
    ctx.throttle.recordSuccess();
    startSession(c, ctx);
    return c.json({ ok: true });
  });

  app.delete("/api/web-auth", (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: isSecure(c), httpOnly: true, sameSite: "Lax" });
    return c.json({ ok: true });
  });
}

/** `/?token=…` from the startup URL: set the cookie, then drop the token from the address bar. */
function tokenLogin(c: Context, ctx: ServerContext, token: string): Response {
  const retryAfterMs = ctx.throttle.retryAfterMs();
  if (retryAfterMs > 0) return tooManyAttempts(c, retryAfterMs);
  if (ctx.config.auth !== "token" || !ctx.auth.checkCredential(token)) {
    ctx.throttle.recordFailure();
    return c.redirect("/login", 302);
  }
  ctx.throttle.recordSuccess();
  startSession(c, ctx);
  const url = new URL(c.req.url);
  url.searchParams.delete("token");
  c.header("Referrer-Policy", "no-referrer");
  // One leading slash: `//host/…` in Location is another site (open redirect).
  return c.redirect(`/${url.pathname.replace(/^[/\\]+/, "")}${url.search}`, 303);
}

function startSession(c: Context, ctx: ServerContext): void {
  setCookie(c, SESSION_COOKIE, ctx.auth.issueSession(), {
    path: "/",
    httpOnly: true,
    // Lax keeps the cookie on top-level navigations into the app; the request
    // guard, not SameSite, is what stops cross-site requests.
    sameSite: "Lax",
    secure: isSecure(c),
    maxAge: SESSION_MAX_AGE_S,
  });
}

function tooManyAttempts(c: Context, retryAfterMs: number): Response {
  c.header("Retry-After", String(retryAfterSeconds(retryAfterMs)));
  c.header("Cache-Control", "no-store");
  return c.json({ error: "Too many failed attempts", retryAfterMs }, 429);
}

async function serveSpa(c: Context, ctx: ServerContext): Promise<Response> {
  const root = ctx.config.webDir;
  if (!root) return c.html(PLACEHOLDER_HTML);
  const found = await readStatic(root, c.req.path);
  if (!found && c.req.path.startsWith("/assets/")) return c.text("Not found", 404);
  const file = found ?? (await indexFile(root));
  if (!file) return c.html(PLACEHOLDER_HTML);
  if (file.type.startsWith("text/html")) {
    const scriptHashes = inlineScriptHashes(file.body.toString("utf8"));
    c.header("Content-Security-Policy", pageCsp({ frameAncestors: ctx.config.frameAncestors, scriptHashes }));
  }
  c.header("Content-Type", file.type);
  c.header("Cache-Control", file.immutable ? "public, max-age=31536000, immutable" : "no-cache");
  return c.body(new Uint8Array(file.body));
}

/** The PWA manifest. The name is configuration (P2W_APP_NAME), so it is served, not built. */
export function webManifest(appName: string): Record<string, unknown> {
  return {
    id: "/",
    name: appName,
    short_name: appName,
    description: "Web interface for the pi coding agent",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#faf9f7",
    theme_color: "#1d1c1a",
    categories: ["developer", "productivity"],
    lang: "en",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
