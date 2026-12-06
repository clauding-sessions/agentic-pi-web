// pi's `httpProxy` setting: which URLs pi accepts, and how Pi2Web applies the
// setting to itself (T6.6/1). pi applies it to its own HTTP clients; Pi2Web
// starts once more with Node's proxy support (`NODE_USE_ENV_PROXY`) and the
// proxy in `HTTP(S)_PROXY`, so its own requests and its child processes
// (pi, npm, git) use it too. The environment's own proxy variables win.

/** The setting's proxy the running server was started with; empty when none. */
export const SETTINGS_PROXY_ENV = "P2W_SETTINGS_PROXY";

/** Loopback never goes through the proxy: the bridge, local models, MCP servers on this machine. */
const LOOPBACK = ["localhost", "127.0.0.1", "::1"];

/** pi's accepted proxy URL: http(s) with an origin only, or socks with a host. */
export function parseHttpProxy(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol === "http:" || url.protocol === "https:") {
      if (url.pathname !== "/" || url.search || url.hash) return undefined;
    } else if ((url.protocol !== "socks5:" && url.protocol !== "socks:") || !url.hostname) return undefined;
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    return value.trim();
  } catch {
    return undefined;
  }
}

/** An environment's own `http(s)_proxy`, either case; a value Pi2Web set from the setting does not count. */
export function environmentProxy(env: NodeJS.ProcessEnv, variable: "http_proxy" | "https_proxy"): { url: string; label: string } | undefined {
  const own = env[SETTINGS_PROXY_ENV] || undefined;
  for (const label of [variable, variable.toUpperCase()]) {
    const url = env[label];
    if (url !== undefined && url !== own) return { url, label };
  }
  return undefined;
}

/**
 * The environment Pi2Web restarts with to use a proxy for itself, or
 * undefined when it runs as it is: already started with Node's proxy
 * support, or no proxy anywhere. Node's support takes http(s) proxies only;
 * a socks proxy stays pi's own.
 */
export function proxyLaunchEnv(env: NodeJS.ProcessEnv, settingsProxy: string | undefined): NodeJS.ProcessEnv | undefined {
  if (env.NODE_USE_ENV_PROXY === "1" || env[SETTINGS_PROXY_ENV] !== undefined) return undefined;
  const usable = settingsProxy && /^https?:/i.test(settingsProxy) ? settingsProxy : undefined;
  const own = environmentProxy(env, "http_proxy") ?? environmentProxy(env, "https_proxy");
  if (!usable && !own) return undefined;
  const out: NodeJS.ProcessEnv = { ...env, NODE_USE_ENV_PROXY: "1", [SETTINGS_PROXY_ENV]: usable ?? "" };
  if (usable && !environmentProxy(env, "http_proxy")) out.HTTP_PROXY = usable;
  if (usable && !environmentProxy(env, "https_proxy")) out.HTTPS_PROXY = usable;
  const noProxy = (env.no_proxy ?? env.NO_PROXY ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const merged = [...noProxy, ...LOOPBACK.filter((host) => !noProxy.includes(host))].join(",");
  out.NO_PROXY = merged;
  if (env.no_proxy !== undefined) out.no_proxy = merged;
  return out;
}
