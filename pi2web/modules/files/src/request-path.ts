import type { Context } from "hono";
import { filePathFromApiPath } from "@pi2web/files";
import { fail } from "@pi2web/server";

/**
 * The absolute path after `/api/files/`, each segment decoded once. Read from
 * the raw URL: an encoded slash inside a segment (`a%2F..%2Fb`) must reach the
 * `..` check, which then refuses it.
 */
export function requestedFilePath(c: Context): string {
  const rest = new URL(c.req.url).pathname.slice("/api/files/".length);
  try {
    return filePathFromApiPath(rest.split("/").map(decodeURIComponent).join("/"));
  } catch {
    fail(400, "Invalid path");
  }
}
