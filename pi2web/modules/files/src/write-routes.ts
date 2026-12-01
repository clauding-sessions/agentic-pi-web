// POST /api/files/<path>: uploads (and their conflict check), new folder,
// move or rename, delete, and allowing a directory link's target. One folder
// check for all of them (`resolveManagedDirectory`), so the write paths cannot
// drift apart. Every refusal is a short message (S11).
import type { Context } from "hono";
import {
  FileManageError,
  UploadError,
  checkLinkedDirectoryApproval,
  createDirectory,
  deleteEntry,
  inspectUploadTargets,
  moveEntry,
  prepareUploadDestination,
  replaceUploadFile,
  resolveManagedDirectory,
  validateUploadPaths,
  writeNewUploadFile,
  type FileAccess,
} from "@pi2web/files";
import { fail, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { AllowLinkBody, FilePostQuery, MkdirBody, MoveBody, UploadCheckBody } from "./schemas.ts";
import { requestedFilePath } from "./request-path.ts";

/** One limit for a request's files together; a single file may use all of it. */
export const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
/** Multipart framing on top: a folder adds a part per file for its path. */
export const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_TOTAL_BYTES + 16 * 1024 * 1024;
const JSON_BODY_MAX_BYTES = 1024 * 1024;

async function managed<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FileManageError) fail(error.status, error.message);
    throw error;
  }
}

/** The JSON writes share the upload's large body limit; they need far less. */
function limitJsonBody(c: Context): void {
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > JSON_BODY_MAX_BYTES) fail(413, "Request body too large");
}

async function upload(c: Context, directory: string, conflict: "error" | "overwrite" | "skip"): Promise<Response> {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    fail(400, "Invalid upload");
  }
  const files = form.getAll("files").filter((entry) => typeof entry !== "string");
  if (files.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) fail(413, "Uploads must total 100MB or less");
  // A `paths` entry beside each file; without them, each file's own name.
  const pathEntries = form.getAll("paths");
  if (pathEntries.length > 0 && (pathEntries.length !== files.length || pathEntries.some((entry) => typeof entry !== "string"))) {
    fail(400, "paths must name each file");
  }
  const uploadPaths = pathEntries.length > 0 ? (pathEntries as string[]) : files.map((file) => file.name);
  const invalid = validateUploadPaths(uploadPaths);
  if (invalid) fail(400, invalid);

  const inspection = inspectUploadTargets(directory, uploadPaths);
  if (conflict === "error" && inspection.conflicts.length > 0) {
    return c.json({ error: "One or more files already exist", conflicts: inspection.conflicts, nonReplaceable: inspection.nonReplaceable }, 409);
  }
  const conflicts = new Set(inspection.conflicts);
  const nonReplaceable = new Set(inspection.nonReplaceable);
  const uploaded: string[] = [];
  const skipped: string[] = [];
  const errors: { name: string; error: string }[] = [];
  for (const [index, file] of files.entries()) {
    const uploadPath = uploadPaths[index] as string;
    if (conflicts.has(uploadPath) && conflict === "skip") {
      skipped.push(uploadPath);
      continue;
    }
    if (conflicts.has(uploadPath) && nonReplaceable.has(uploadPath)) {
      errors.push({ name: uploadPath, error: "Cannot replace a directory or symbolic link" });
      continue;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const destination = prepareUploadDestination(directory, uploadPath);
      if (conflicts.has(uploadPath)) await replaceUploadFile(destination, bytes);
      else await writeNewUploadFile(destination, bytes);
      uploaded.push(uploadPath);
    } catch (error) {
      // Said without the errno text, which carries the server's absolute path.
      const message =
        error instanceof UploadError ? error.message : (error as NodeJS.ErrnoException).code === "EEXIST" ? "Already exists" : "Could not write the file";
      errors.push({ name: uploadPath, error: message });
    }
  }
  return c.json({ uploaded, skipped, errors }, errors.length > 0 ? 207 : 200);
}

export function writeRoutes(app: App, _ctx: ServerContext, access: FileAccess): void {
  app.post("/api/files/*", async (c) => {
    const target = requestedFilePath(c);
    const { type, conflict } = readQuery(c, FilePostQuery);
    if (type !== "upload") limitJsonBody(c);
    const roots = await access.roots();

    if (type === "allow-link") {
      const { target: expected } = await readJson(c, AllowLinkBody);
      const approval = await checkLinkedDirectoryApproval(target, expected, roots);
      if (!approval.ok) fail(approval.status, approval.error);
      // The user's explicit choice, as choosing that folder as a project would be.
      if (!approval.alreadyAllowed) access.grant(approval.target);
      return c.json({ path: approval.target });
    }
    if (type === "mkdir") {
      const { name } = await readJson(c, MkdirBody);
      return c.json({ path: await managed(() => createDirectory(target, name, roots)) });
    }
    if (type === "move") {
      const { destination, name } = await readJson(c, MoveBody);
      return c.json({ path: await managed(() => moveEntry(target, destination, name, roots)) });
    }
    if (type === "delete") {
      await managed(() => deleteEntry(target, roots));
      return c.json({ ok: true });
    }

    // Each file's path is relative to the upload folder.
    const directory = await managed(() => resolveManagedDirectory(target, roots));
    if (type === "upload-check") {
      const { paths } = await readJson(c, UploadCheckBody);
      const invalid = validateUploadPaths(paths);
      if (invalid) fail(400, invalid);
      return c.json(inspectUploadTargets(directory, paths));
    }
    return upload(c, directory, conflict);
  });
}
