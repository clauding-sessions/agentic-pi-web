// What Settings › General shows of pi's `httpProxy`: the address without
// credentials, which variable each protocol's proxy comes from, and whether
// the server must restart to use a changed setting (T6.6/1).
import { SETTINGS_PROXY_ENV, environmentProxy } from "@pi2web/pi-config";

/**
 * The saved URL may hold credentials: the address is shown without them.
 * `restartPending`: the setting differs from the one this server and its pi
 * processes started with (T6.6/1).
 */
export function proxyView(proxyUrl: string | undefined, env: NodeJS.ProcessEnv = process.env) {
  const url = proxyUrl ? new URL(proxyUrl) : undefined;
  const sources = proxySources(proxyUrl, env);
  const started = env[SETTINGS_PROXY_ENV] || undefined;
  const applies = proxyUrl === undefined || /^https?:/i.test(proxyUrl);
  const fromSettings = sources.http === "settings" || sources.https === "settings" || started !== undefined;
  return { enabled: url !== undefined, displayAddress: url ? `${url.protocol}//${url.host}` : null, sources, restartPending: fromSettings && applies && started !== proxyUrl };
}

/** Which proxy pi's HTTP clients use: the environment's own `http(s)_proxy` wins over the setting. */
export function proxySources(proxyUrl: string | undefined, env: NodeJS.ProcessEnv): { http: string; https: string } {
  const source = (variable: "http_proxy" | "https_proxy") => environmentProxy(env, variable) ?? { url: proxyUrl, label: "settings" };
  const http = source("http_proxy");
  const https = source("https_proxy");
  const httpLabel = http.url ? http.label : "direct";
  return { http: httpLabel, https: https.url ? https.label : httpLabel };
}
