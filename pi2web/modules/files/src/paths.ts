// The file path in `/api/files/<path>`: each URL segment decoded on its own.
// URL parsing already drops `.` and `..` segments (also `%2e%2e`); a segment
// that decodes to a slash (`link%2F..%2Fx`) would smuggle one back in, so the
// path is refused, as one with a NUL is.
import type { Context } from "hono";
import { FileAccessError, type FileRoots } from "@pi2web/file-access";

const PREFIX = "/api/files";

export function filePathOf(c: Context): string {
  const pathname = new URL(c.req.url).pathname;
  const rest = pathname.startsWith(`${PREFIX}/`) ? pathname.slice(PREFIX.length + 1) : "";
  const segments: string[] = [];
  for (const raw of rest.split("/")) {
    if (raw === "") continue;
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      throw new FileAccessError(400, "Invalid path");
    }
    if (segment.includes("/") || segment.includes("\0") || segment === "." || segment === "..") throw new FileAccessError(403, "Access denied");
    segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

/** Runs a handler, turning a FileAccessError into its short answer. */
export async function answer(c: Context, handler: () => Promise<Response>): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof FileAccessError) return c.json({ error: error.message }, error.status);
    throw error;
  }
}

/** A folder the client names for a project-wide request (the @ index): its real path inside the roots. */
export async function projectFolder(roots: FileRoots, cwd: string): Promise<string> {
  const real = await roots.locate(cwd);
  if (real === undefined) throw new FileAccessError(403, "Access denied");
  return real;
}
