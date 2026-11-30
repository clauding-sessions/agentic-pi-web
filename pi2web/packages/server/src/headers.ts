// Security headers. The SPA gets a strict page CSP: no remote images, frames
// or connections (S4), so content rendered from a transcript cannot send data
// anywhere. API answers are data, never documents.

// One CSP source expression: a scheme, `*`, or a host with optional scheme,
// wildcard subdomain and port. Nothing that could end the directive or add a keyword.
const SOURCE_EXPRESSION =
  /^(?:\*|[a-z][a-z0-9+.-]*:|(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\*|(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::(?:\d{1,5}|\*))?\/?)$/i;

export function isFrameAncestorSource(value: string): boolean {
  return SOURCE_EXPRESSION.test(value);
}

export interface PageCspOptions {
  frameAncestors: readonly string[];
  /** `sha256-…` hashes of inline scripts the SPA needs (theme init). */
  scriptHashes?: readonly string[];
}

export function pageCsp({ frameAncestors, scriptHashes = [] }: PageCspOptions): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...scriptHashes.map((h) => `'${h}'`)].join(" "),
    // React and the Markdown, Mermaid and KaTeX renderers set style attributes.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    ["frame-ancestors 'self'", ...frameAncestors].join(" "),
  ].join("; ");
}

/** For API answers and anything that is not our page: nothing may run or frame it. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; sandbox";

const COMMON: [string, string][] = [
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "no-referrer"],
  ["Cross-Origin-Opener-Policy", "same-origin"],
  ["Cross-Origin-Resource-Policy", "same-origin"],
  ["Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()"],
];

export function pageHeaders(options: PageCspOptions): [string, string][] {
  const headers: [string, string][] = [...COMMON, ["Content-Security-Policy", pageCsp(options)]];
  // X-Frame-Options cannot name another origin; it only guards old browsers.
  if (options.frameAncestors.length === 0) headers.push(["X-Frame-Options", "SAMEORIGIN"]);
  return headers;
}

export function apiHeaders(): [string, string][] {
  return [...COMMON, ["Content-Security-Policy", API_CSP], ["Cache-Control", "no-store"]];
}
