// POST /api/files/<path>?type=…
// upload (multipart, `conflict=error|overwrite|skip`) and upload-check
// ({ paths }) into the folder <path>; mkdir ({ name }) in it; move
// ({ destination, name }) and delete of the entry <path>; allow-link
// ({ target }) for a directory link the listing showed leading outside.
import {
  FileAccessError,
  MAX_UPLOAD_FILES,
  MAX_UPLOAD_TOTAL_BYTES,
  UploadError,
  approveLinkedDirectory,
  createDirectory,
  deleteEntry,
  inspectUploadTargets,
  managedDirectory,
  moveEntry,
  prepareUploadDestination,
  replaceUploadFile,
  sessionFileRoots,
  validateUploadPaths,
  writeNewUploadFile,
  type UploadConflictStrategy,
} from "@pi2web/file-access";
import { readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import type { Context } from "hono";
import { answer, filePathOf } from "./paths.ts";
import { AllowLinkBody, MkdirBody, MoveBody, UploadCheckBody, WriteQuery } from "./schemas.ts";

/** Multipart boundaries and the per-file path fields come on top of the files. */
export const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_TOTAL_BYTES + 16 * 1024 * 1024;
const TOO_LARGE = "Uploads must total 100MB or less";

async function upload(c: Context, directory: string, strategy: UploadConflictStrategy): Promise<Response> {
  let form: FormData;
  try {
    form = await c.req.raw.formData();
  } catch {
    throw new FileAccessError(400, "Invalid upload");
  }
  const files = form.getAll("files").filter((entry) => typeof entry !== "string");
  if (files.length > MAX_UPLOAD_FILES) throw new FileAccessError(400, `At most ${MAX_UPLOAD_FILES} files per upload`);
  if (files.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) throw new FileAccessError(413, TOO_LARGE);
  // A `paths` entry beside each file (a folder's files); without them, each file's own name.
  const pathEntries = form.getAll("paths");
  if (pathEntries.length > 0 && (pathEntries.length !== files.length || pathEntries.some((p) => typeof p !== "string"))) {
    throw new FileAccessError(400, "paths must name each file");
  }
  const paths = pathEntries.length > 0 ? (pathEntries as string[]) : files.map((file) => file.name);
  const invalid = validateUploadPaths(paths);
  if (invalid) throw new FileAccessError(400, invalid);

  const inspection = inspectUploadTargets(directory, paths);
  if (strategy === "error" && inspection.conflicts.length > 0) {
    return c.json({ error: "One or more files already exist", ...inspection }, 409);
  }
  const conflicts = new Set(inspection.conflicts);
  const nonReplaceable = new Set(inspection.nonReplaceable);
  const uploaded: string[] = [];
  const skipped: string[] = [];
  const errors: { name: string; error: string }[] = [];
  for (const [index, file] of files.entries()) {
    const path = paths[index] ?? file.name;
    if (conflicts.has(path) && strategy === "skip") {
      skipped.push(path);
      continue;
    }
    if (conflicts.has(path) && nonReplaceable.has(path)) {
      errors.push({ name: path, error: "Cannot replace a directory or symbolic link" });
      continue;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const destination = prepareUploadDestination(directory, path);
      // Async writes: a 100 MB file written synchronously would stall every stream this server serves.
      if (conflicts.has(path)) await replaceUploadFile(destination, bytes);
      else await writeNewUploadFile(destination, bytes);
      uploaded.push(path);
    } catch (error) {
      // Short reasons only: an errno text carries the server's absolute path (B8).
      errors.push({ name: path, error: error instanceof UploadError ? error.message : "Could not write the file" });
    }
  }
  return c.json({ uploaded, skipped, errors }, errors.length > 0 ? 207 : 200);
}

export function writeRoutes(app: App, ctx: ServerContext): void {
  const roots = sessionFileRoots(ctx);
  app.post("/api/files/*", (c) =>
    answer(c, async () => {
      const path = filePathOf(c);
      const { type, conflict } = readQuery(c, WriteQuery);
      switch (type) {
        case "allow-link": {
          // The user's click on "Allow browsing": the grant picking the folder as a project gives.
          const { target } = await readJson(c, AllowLinkBody);
          const approval = await approveLinkedDirectory(path, target, roots);
          if (!approval.alreadyAllowed) roots.allow(approval.target);
          return c.json({ path: approval.target });
        }
        case "mkdir": {
          const { name } = await readJson(c, MkdirBody);
          return c.json({ path: await createDirectory(path, name, roots) });
        }
        case "move": {
          const { destination, name } = await readJson(c, MoveBody);
          return c.json({ path: await moveEntry(path, destination, name, roots) });
        }
        case "delete":
          await deleteEntry(path, roots);
          return c.json({ ok: true });
        case "upload-check": {
          const { paths } = await readJson(c, UploadCheckBody);
          const invalid = validateUploadPaths(paths);
          if (invalid) throw new FileAccessError(400, invalid);
          return c.json(inspectUploadTargets(await managedDirectory(path, roots), paths));
        }
        case "upload":
          return upload(c, await managedDirectory(path, roots), conflict);
      }
    }),
  );
}
