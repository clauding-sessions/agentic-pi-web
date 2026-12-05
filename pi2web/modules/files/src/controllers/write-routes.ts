// POST /api/files/<path>?type=upload|upload-check|allow-link|mkdir|move|delete.
// upload and upload-check: the path is the folder; mkdir: the parent, body
// { name }; move: the entry, body { destination, name } (a rename keeps the
// folder); delete: the entry; allow-link: the link, body { target } as listed.
import type { Context } from "hono";
import { MAX_UPLOAD_TOTAL_BYTES } from "@pi2web/files";
import { fail, readJson, readQuery, type App } from "@pi2web/server";
import { AllowLinkBody, DeleteBody, MkdirBody, MoveBody, UploadCheckBody, WriteQuery } from "../models/schemas.ts";
import type { FileWriteService, UploadFile } from "../services/file-write-service.ts";
import { fileErrors } from "./file-errors.ts";
import { filePathOf } from "./read-routes.ts";

/** Multipart framing and the `paths` fields beside the files; a folder adds one per file. */
export const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_TOTAL_BYTES + 16 * 1024 * 1024;
/** The JSON requests on the same path are small; the upload's limit is not theirs. */
const MAX_JSON_BYTES = 1024 * 1024;

export function writeRoutes(app: App, files: FileWriteService): void {
  app.post("/api/files/*", async (c) => {
    const { type, conflict } = readQuery(c, WriteQuery);
    return fileErrors(async () => {
      const target = filePathOf(c);
      if (type === "upload") {
        const result = await files.upload(target, await uploadedFiles(c), conflict);
        if (result.kind === "conflict") return c.json({ error: "One or more files already exist", conflicts: result.conflicts, nonReplaceable: result.nonReplaceable }, 409);
        const { uploaded, skipped, errors } = result;
        return c.json({ uploaded, skipped, errors }, errors.length > 0 ? 207 : 200);
      }
      if (Number(c.req.header("content-length") ?? 0) > MAX_JSON_BYTES) fail(413, "Request body too large");
      if (type === "allow-link") return c.json({ path: await files.allowLink(target, (await readJson(c, AllowLinkBody)).target) });
      if (type === "mkdir") return c.json({ path: await files.createFolder(target, (await readJson(c, MkdirBody)).name) });
      if (type === "move") {
        const body = await readJson(c, MoveBody);
        return c.json({ path: await files.move(target, body.destination, body.name) });
      }
      if (type === "delete") {
        await readJson(c, DeleteBody);
        await files.delete(target);
        return c.json({ ok: true });
      }
      return c.json(await files.checkUpload(target, (await readJson(c, UploadCheckBody)).paths));
    });
  });
}

/** The multipart body's files, each with its `paths` entry, or its own name without them. */
async function uploadedFiles(c: Context): Promise<UploadFile[]> {
  let form: FormData;
  try {
    form = await c.req.raw.formData();
  } catch {
    // The body limit answers a body over the limit itself, before this.
    fail(400, "Invalid upload");
  }
  const files = form.getAll("files").filter((entry) => typeof entry !== "string");
  if (files.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) fail(413, "Uploads must total 100MB or less");
  const pathEntries = form.getAll("paths");
  if (pathEntries.length > 0 && (pathEntries.length !== files.length || pathEntries.some((p) => typeof p !== "string"))) {
    fail(400, "paths must name each file");
  }
  return files.map((file, index) => ({
    path: pathEntries.length > 0 ? (pathEntries[index] as string) : file.name,
    bytes: async () => new Uint8Array(await file.arrayBuffer()),
  }));
}
