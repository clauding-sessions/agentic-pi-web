// The DOCX preview: mammoth turns the document into HTML (no access to files
// the document links to; images inline as data: URLs).
import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import mammoth from "mammoth";
import { DOCX_PREVIEW_MAX_BYTES } from "@pi2web/files";
import { ServiceError } from "@pi2web/server";

/** The document's body as HTML, read through the handle the route checked (not by path again). */
export async function docxToHtml(handle: FileHandle, info: Stats): Promise<string> {
  if (info.size > DOCX_PREVIEW_MAX_BYTES) throw new ServiceError("too_large", "DOCX too large for preview (>10MB)");
  const buffer = await handle.readFile();
  try {
    return (await mammoth.convertToHtml({ buffer }, { externalFileAccess: false, convertImage: mammoth.images.dataUri })).value;
  } catch {
    throw new ServiceError("invalid", "Not a readable DOCX file");
  }
}
