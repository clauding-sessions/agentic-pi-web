// POST /api/files/<path>?type=upload|upload-check|allow-link|mkdir|move|delete.
// upload and upload-check: the path is the folder; mkdir: the parent, body
// { name }; move: the entry, body { destination, name } (a rename keeps the
// folder); delete: the entry; allow-link: the link, body { target } as listed.
import type { Context } from "hono";
import {
  MAX_UPLOAD_TOTAL_BYTES,
  UploadPathError,
  approveLinkTarget,
  createDirectory,
  deleteEntry,
  inspectUploadTargets,
  moveEntry,
  prepareUploadDestination,
  replaceFile,
  resolveManagedDirectory,
  validateUploadPaths,
  writeNewFile,
  type ChosenFolders,
  type FileScope,
  type UploadConflictStrategy,
} from "@pi2web/files";
import { fail, readJson, readQuery, type App } from "@pi2web/server";
import { filePathOf } from "./read-routes.ts";
import { AllowLinkBody, DeleteBody, MkdirBody, MoveBody, UploadCheckBody, WriteQuery } from "./schemas.ts";
import { fileErrors } from "./scope.ts";

/** Multipart framing and the `paths` fields beside the files; a folder adds one per file. */
export const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_TOTAL_BYTES + 16 * 1024 * 1024;
/** The JSON requests on the same path are small; the upload's limit is not theirs. */
const MAX_JSON_BYTES = 1024 * 1024;

export function writeRoutes(app: App, scope: FileScope, chosen: ChosenFolders): void {
  app.post("/api/files/*", async (c) => {
    const { type, conflict } = readQuery(c, WriteQuery);
    return fileErrors(async () => {
      const target = filePathOf(c);
      if (type === "upload") return upload(c, scope, target, conflict);
      if (Number(c.req.header("content-length") ?? 0) > MAX_JSON_BYTES) fail(413, "Request body too large");
      if (type === "allow-link") {
        const { target: expected } = await readJson(c, AllowLinkBody);
        const approval = await approveLinkTarget(scope, target, expected);
        if (!approval.alreadyAllowed) await chosen.add(approval.target);
        return c.json({ path: approval.target });
      }
      if (type === "mkdir") return c.json({ path: await createDirectory(scope, target, (await readJson(c, MkdirBody)).name) });
      if (type === "move") {
        const body = await readJson(c, MoveBody);
        return c.json({ path: await moveEntry(scope, target, body.destination, body.name) });
      }
      if (type === "delete") {
        await readJson(c, DeleteBody);
        await deleteEntry(scope, target);
        return c.json({ ok: true });
      }
      const { paths } = await readJson(c, UploadCheckBody);
      const directory = await resolveManagedDirectory(scope, target);
      const invalid = validateUploadPaths(paths);
      if (invalid) fail(400, invalid);
      return c.json(inspectUploadTargets(directory, paths));
    });
  });
}

async function upload(c: Context, scope: FileScope, target: string, strategy: UploadConflictStrategy): Promise<Response> {
  const directory = await resolveManagedDirectory(scope, target);
  let form: FormData;
  try {
    form = await c.req.raw.formData();
  } catch {
    // The body limit answers a body over the limit itself, before this.
    fail(400, "Invalid upload");
  }
  const files = form.getAll("files").filter((entry) => typeof entry !== "string");
  if (files.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) fail(413, "Uploads must total 100MB or less");
  // A `paths` entry beside each file; without them, each file's own name.
  const pathEntries = form.getAll("paths");
  if (pathEntries.length > 0 && (pathEntries.length !== files.length || pathEntries.some((p) => typeof p !== "string"))) {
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
  const errors: { name: string; error: string }[] = [];
  for (const [index, file] of files.entries()) {
    const uploadPath = uploadPaths[index] ?? file.name;
    if (conflicts.has(uploadPath) && strategy === "skip") {
      skipped.push(uploadPath);
      continue;
    }
    if (nonReplaceable.has(uploadPath)) {
      errors.push({ name: uploadPath, error: "Cannot replace a folder or link" });
      continue;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const destination = prepareUploadDestination(directory, uploadPath);
      if (conflicts.has(uploadPath)) await replaceFile(destination, bytes);
      else await writeNewFile(destination, bytes);
      uploaded.push(uploadPath);
    } catch (error) {
      // Short reasons only: an errno message carries the server's absolute path.
      errors.push({ name: uploadPath, error: uploadError(error) });
    }
  }
  return c.json({ uploaded, skipped, errors }, errors.length > 0 ? 207 : 200);
}

function uploadError(error: unknown): string {
  if (error instanceof UploadPathError) return error.message;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "EEXIST") return "Already exists";
  if (code === "EACCES" || code === "EPERM") return "Permission denied";
  if (code === "ENOSPC") return "Disk full";
  return "Could not write the file";
}
