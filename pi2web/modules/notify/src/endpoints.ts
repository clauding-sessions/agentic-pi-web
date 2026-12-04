// Which push endpoints the server will send to (S12). A subscription's
// endpoint is a URL the browser hands over, and the server POSTs to it later:
// without a limit, anyone who can call /api/push/subscribe makes the server
// send requests to any address it can reach (an internal service, the
// router), again on every finished run. So only the push services of the
// browsers count, over HTTPS on the standard port, plus hosts the operator
// names in P2W_PUSH_HOSTS (a self-hosted service).

/** Push services by exact host. */
const KNOWN_HOSTS = new Set([
  // Chrome, Android, Opera, Brave, Samsung Internet (Firebase Cloud Messaging)
  "fcm.googleapis.com",
  // Firefox (Mozilla autopush)
  "updates.push.services.mozilla.com",
  // Safari on macOS and iOS
  "web.push.apple.com",
]);

/** Push services by domain: Edge's Windows Push Notification Services name a host per region (`wns2-par02p.notify.windows.com`). */
const KNOWN_DOMAINS = ["notify.windows.com"];

/** Longer than any push service's endpoint (they are around 200–500 characters). */
export const MAX_ENDPOINT_LENGTH = 2048;

export type EndpointVerdict = { ok: true; url: URL } | { ok: false; reason: string };

export function checkEndpoint(endpoint: string, extraHosts: readonly string[] = []): EndpointVerdict {
  if (endpoint.length > MAX_ENDPOINT_LENGTH) return { ok: false, reason: "too long" };
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, reason: "not a URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "not https" };
  if (url.username || url.password) return { ok: false, reason: "credentials in the URL" };
  // Only the standard port (URL drops an explicit ":443" itself).
  if (url.port !== "") return { ok: false, reason: "a port" };
  const host = url.hostname.toLowerCase();
  const known =
    KNOWN_HOSTS.has(host) ||
    KNOWN_DOMAINS.some((domain) => host.endsWith(`.${domain}`) && /^[a-z0-9-]+$/.test(host.slice(0, -domain.length - 1))) ||
    extraHosts.includes(host);
  return known ? { ok: true, url } : { ok: false, reason: "not a known push service" };
}
