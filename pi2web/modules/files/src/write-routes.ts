// POST /api/files/<path>?type=upload|upload-check|allow-link|mkdir|move|delete.
// upload: the path is the target folder, multipart `files` with a `paths`
// entry beside each (`folder/sub/name` for a folder's file). mkdir: the path
// is the parent, body { name }. move: the path is the entry, body
// { destination, name } (a rename keeps its folder). delete: the entry.
import type { Context } from "hono";
import {
  FileError,
  checkLinkedDirectory,
  createDirectory,
  deleteEntry,
  errnoCode,
  inspectUploadTargets,
  moveEntry,
  prepareUploadDestination,
  replaceUploadFile,
  resolveManagedDirectory,
  validateUploadPaths,
  writeNewUploadFile,
  type FileRoots,
  type UploadConflictStrategy,
} from "@pi2web/files";
import { fail, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { answerFileErrors, requestFilePath } from "./context.ts";
import { AllowLinkBody, MAX_UPLOAD_FILES, MkdirBody, MoveBody, UploadCheckBody, WriteQuery } from "./schemas.ts";

/** One limit for a request's files together; a single file may use all of it. */
export const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
/** Multipart framing and the `paths` parts are bounded too; a folder adds one per file. */
export const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_TOTAL_BYTES + 16 * 1024 * 1024;

export function writeRoutes(app: App, ctx: ServerContext, roots: FileRoots): void {
  app.post("/api/files/*", (c) =>
    answerFileErrors(c, async () => {
      const target = requestFilePath(c.req.url);
      const { type, conflict } = readQuery(c, WriteQuery);
      const rootSet = await roots.get();
      switch (type) {
        case "allow-link": {
          // Only from the operator's click on a listed link; grants what choosing that folder would.
          const { target: expected } = await readJson(c, AllowLinkBody);
          const approval = checkLinkedDirectory(target, expected, rootSet);
          if (!approval.alreadyAllowed) {
            roots.allow(approval.target);
            ctx.log.info(`Linked folder allowed for this run: ${approval.target}`);
          }
          return c.json({ path: approval.target });
        }
        case "mkdir": {
          const { name } = await readJson(c, MkdirBody);
          return c.json({ path: await createDirectory(target, name, rootSet) });
        }
        case "move": {
          const { destination, name } = await readJson(c, MoveBody);
          return c.json({ path: await moveEntry(target, destination, name, rootSet) });
        }
        case "delete":
          await deleteEntry(target, rootSet);
          return c.json({ ok: true });
        case "upload-check": {
          const directory = resolveManagedDirectory(target, rootSet);
          const { paths } = await readJson(c, UploadCheckBody);
          const error = validateUploadPaths(paths);
          if (error) fail(400, error);
          return c.json(inspectUploadTargets(directory, paths));
        }
        case "upload":
          return upload(c, resolveManagedDirectory(target, rootSet), conflict);
      }
    }),
  );
}

async function readForm(c: Context): Promise<FormData> {
  const type = c.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  // Only multipart: a cross-site form could send it, but the request guard refuses those first.
  if (type !== "multipart/form-data") fail(415, "Content-Type must be multipart/form-data");
  try {
    return await c.req.formData();
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 413) throw error;
    fail(400, "Invalid upload");
  }
}

async function upload(c: Context, directory: string, strategy: UploadConflictStrategy): Promise<Response> {
  const form = await readForm(c);
  const files = form.getAll("files").filter((entry) => typeof entry !== "string");
  if (files.length > MAX_UPLOAD_FILES) fail(400, "Too many files in one upload");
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
  if (strategy === "error" && inspection.conflicts.length > 0) {
    return c.json({ error: "One or more files already exist", conflicts: inspection.conflicts, nonReplaceable: inspection.nonReplaceable }, 409);
  }
  const conflicts = new Set(inspection.conflicts);
  const nonReplaceable = new Set(inspection.nonReplaceable);
  const uploaded: string[] = [];
  const skipped: string[] = [];
  const errors: Array<{ name: string; error: string }> = [];
  for (const [index, file] of files.entries()) {
    const uploadPath = uploadPaths[index] ?? file.name;
    if (conflicts.has(uploadPath) && strategy === "skip") {
      skipped.push(uploadPath);
      continue;
    }
    if (conflicts.has(uploadPath) && nonReplaceable.has(uploadPath)) {
      errors.push({ name: uploadPath, error: "Cannot replace a folder or link" });
      continue;
    }
    try {
      const destination = prepareUploadDestination(directory, uploadPath);
      const bytes = new Uint8Array(await file.arrayBuffer());
      // Async writes: a 100 MB file written synchronously would stall every stream this server serves.
      if (conflicts.has(uploadPath)) await replaceUploadFile(destination, bytes);
      else await writeNewUploadFile(destination, bytes);
      uploaded.push(uploadPath);
    } catch (error) {
      // Never errno text: it carries the server's absolute path.
      errors.push({ name: uploadPath, error: uploadErrorText(error) });
    }
  }
  return c.json({ uploaded, skipped, errors }, errors.length > 0 ? 207 : 200);
}

function uploadErrorText(error: unknown): string {
  if (error instanceof FileError) return error.message;
  const code = errnoCode(error);
  // Something took the name since the check, or another file of this upload did on a case-insensitive disk.
  if (code === "EEXIST") return "Already exists";
  if (code === "EACCES" || code === "EPERM") return "Permission denied";
  if (code === "ENOSPC") return "Disk full";
  return "Could not write the file";
}
