// An upload's multipart body (POST /api/files/<folder>?type=upload): its files,
// each with its `paths` entry (a folder's upload names each file's place), or
// its own name without them. Shared by the local file tree (modules/files) and
// a remote PC's (modules/remote, T12.4/3).
import type { Context } from "hono";
import { fail } from "./http.ts";

export interface UploadedFile {
  /** The path below the target folder: the file's name, or its place in an uploaded folder. */
  path: string;
  bytes: () => Promise<Uint8Array>;
}

export async function readUploadForm(c: Context, maxTotalBytes: number): Promise<UploadedFile[]> {
  let form: FormData;
  try {
    form = await c.req.raw.formData();
  } catch {
    // The body limit answers a body over the limit itself, before this.
    fail(400, "Invalid upload");
  }
  const files = form.getAll("files").filter((entry) => typeof entry !== "string");
  if (files.reduce((total, file) => total + file.size, 0) > maxTotalBytes) fail(413, `Uploads must total ${Math.round(maxTotalBytes / (1024 * 1024))}MB or less`);
  const pathEntries = form.getAll("paths");
  if (pathEntries.length > 0 && (pathEntries.length !== files.length || pathEntries.some((p) => typeof p !== "string"))) {
    fail(400, "paths must name each file");
  }
  return files.map((file, index) => ({
    path: pathEntries.length > 0 ? (pathEntries[index] as string) : file.name,
    bytes: async () => new Uint8Array(await file.arrayBuffer()),
  }));
}
