// The checks every request passes before authentication:
// - Host must be a loopback name, an IP literal or an allowed hostname. That
//   defeats DNS rebinding: a rebound name keeps the attacker's hostname.
// - Browser requests to the API, and every state-changing request, must be
//   same-origin by Origin and Fetch Metadata. That defeats CSRF.
import { isIP } from "node:net";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function normalizeHostname(value: string): string {
  const bare = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  return bare.toLowerCase().replace(/\.$/, "");
}

/** Parses `host[:port]`; null for anything with userinfo, a path or odd characters. */
function parseAuthority(value: string): { hostname: string; authority: string } | null {
  if (!value || /[\s/@\\?#]/.test(value)) return null;
  try {
    const url = new URL(`http://${value}`);
    const hostname = normalizeHostname(url.hostname);
    return { hostname, authority: url.port ? `${hostname}:${url.port}` : hostname };
  } catch {
    return null;
  }
}

function isLoopbackName(hostname: string): boolean {
  return hostname === "localhost" || hostname.endsWith(".localhost");
}

function originOf(value: string): string | null {
  try {
    const origin = new URL(value).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

export interface GuardRequest {
  method: string;
  url: string;
  header(name: string): string | undefined;
}

export function isHostAllowed(req: GuardRequest, allowedHosts: readonly string[]): boolean {
  const host = req.header("host");
  const parsed = host ? parseAuthority(host) : null;
  if (!parsed) return false;
  const { hostname } = parsed;
  if (isLoopbackName(hostname) || isIP(hostname)) return true;
  return allowedHosts.some((allowed) => parseAuthority(allowed)?.hostname === hostname);
}

/**
 * Same-origin by the Origin header, or by Fetch Metadata when Origin is absent.
 * Requests with neither come from non-browser clients, which carry no ambient
 * cookies an attacker could ride on; they still need credentials.
 */
export function isSameOrigin(req: GuardRequest): boolean {
  const fetchSite = req.header("sec-fetch-site");
  if (fetchSite === "cross-site" || fetchSite === "same-site") return false;
  const origin = req.header("origin");
  if (origin === undefined) return true;
  const host = req.header("host");
  const scheme = new URL(req.url).protocol;
  const own = host ? originOf(`${scheme}//${host}`) : null;
  const claimed = originOf(origin);
  if (claimed !== null && claimed === own) return true;
  return isProxyRewrittenSameOrigin(req, origin);
}

/**
 * A TLS-terminating relay may leave Origin on https while the request reaches
 * us as http (Azure Dev Tunnels does). Accept only when the authorities match,
 * a proxy says so, and the browser itself reports same-origin.
 */
function isProxyRewrittenSameOrigin(req: GuardRequest, origin: string): boolean {
  if (req.header("sec-fetch-site") !== "same-origin" || !req.header("x-forwarded-proto")) return false;
  const host = req.header("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const a = parseAuthority(originHost);
  const b = host ? parseAuthority(host) : null;
  return a !== null && b !== null && a.authority === b.authority;
}

/**
 * A click on a link from an opaque-origin page (an installed PWA window, or
 * Android Chrome's PDF placeholder) arrives cross-site without Origin. Allow
 * only top-level, user-activated GET navigations to the given paths, whose
 * responses cannot run script in our origin.
 */
export function isUserNavigation(req: GuardRequest, paths: readonly RegExp[]): boolean {
  if (
    req.method !== "GET" ||
    req.header("sec-fetch-mode") !== "navigate" ||
    req.header("sec-fetch-dest") !== "document" ||
    req.header("sec-fetch-user") !== "?1"
  ) {
    return false;
  }
  const { pathname } = new URL(req.url);
  return paths.some((re) => re.test(pathname));
}

export type GuardVerdict = "ok" | "bad-host" | "cross-origin";

export function guard(
  req: GuardRequest,
  options: { allowedHosts: readonly string[]; navigationPaths?: readonly RegExp[] },
): GuardVerdict {
  if (!isHostAllowed(req, options.allowedHosts)) return "bad-host";
  const { pathname } = new URL(req.url);
  const isApi = pathname === "/api" || pathname.startsWith("/api/");
  if (!isApi && SAFE_METHODS.has(req.method)) return "ok";
  if (isSameOrigin(req)) return "ok";
  if (options.navigationPaths && isUserNavigation(req, options.navigationPaths)) return "ok";
  return "cross-origin";
}

export function isJsonContentType(value: string | undefined): boolean {
  const type = value?.split(";", 1)[0]?.trim().toLowerCase();
  return type === "application/json" || Boolean(type?.startsWith("application/") && type.endsWith("+json"));
}
