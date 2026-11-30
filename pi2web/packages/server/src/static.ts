// Serves the built SPA. Hashed assets are cached forever; every other GET
// that is not an API path gets index.html, so client-side routes work.
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

export interface StaticFile {
  body: Buffer;
  type: string;
  immutable: boolean;
}

/**
 * Resolves a URL path inside `root`, refusing anything that escapes it, by
 * `..`, encoded separators or a symlink. Returns undefined when not found.
 */
export async function readStatic(root: string, urlPath: string): Promise<StaticFile | undefined> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return undefined;
  const base = await realpath(root).catch(() => undefined);
  if (!base) return undefined;
  const candidate = resolve(base, `.${decoded.startsWith("/") ? decoded : `/${decoded}`}`);
  if (candidate !== base && !candidate.startsWith(base + sep)) return undefined;
  try {
    const real = await realpath(candidate);
    if (!real.startsWith(base + sep)) return undefined;
    if (!(await stat(real)).isFile()) return undefined;
    const type = TYPES[extname(real).toLowerCase()] ?? "application/octet-stream";
    return { body: await readFile(real), type, immutable: decoded.startsWith("/assets/") };
  } catch {
    return undefined;
  }
}

export function indexFile(root: string): Promise<StaticFile | undefined> {
  return readStatic(root, "/index.html").then((f) => f && { ...f, immutable: false });
}

export const PLACEHOLDER_HTML = `<!doctype html><meta charset="utf-8"><title>Pi2Web</title>
<p>Pi2Web is running. The web UI has not been built yet.</p>`;

