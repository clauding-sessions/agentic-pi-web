// [agentic-fork] The base URL of webhook, resume and execution links (12 §8.2, §8.3):
// PI_WEB_PUBLIC_URL, then Settings › Workflows › public URL, then X-Forwarded-* / the request.

function clean(url: string | undefined): string | undefined {
  const trimmed = url?.trim().replace(/\/+$/, "");
  return trimmed && /^https?:\/\//i.test(trimmed) ? trimmed : undefined;
}

export function publicBaseUrl(request: Request | undefined, settingsUrl?: string, environment: NodeJS.ProcessEnv = process.env): string {
  const configured = clean(environment.PI_WEB_PUBLIC_URL) ?? clean(settingsUrl);
  if (configured) return configured;
  if (!request) return "";
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const host = forwardedHost || request.headers.get("host") || url.host;
  const proto = forwardedProto === "https" || forwardedProto === "http" ? forwardedProto : url.protocol.replace(":", "");
  return `${proto}://${host}`;
}

/** The base without a request (error workflows, notifications): configured value or nothing. */
export function configuredBaseUrl(settingsUrl?: string, environment: NodeJS.ProcessEnv = process.env): string {
  return clean(environment.PI_WEB_PUBLIC_URL) ?? clean(settingsUrl) ?? "";
}
