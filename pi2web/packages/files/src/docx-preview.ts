// The DOCX preview (`@pi2web/files/docx`): mammoth turns the document into
// HTML (no access to files the document links to; images inline as data:
// URLs), set on a page of its own. Its own entry, so only the routes that
// show a preview load mammoth: the local file tree and a remote PC's
// (T12.4/3), whose bytes come from its runner.
import mammoth from "mammoth";
import { docxPreviewPage } from "./docx-page.ts";
import { FileError } from "./paths.ts";
import { DOCX_PREVIEW_MAX_BYTES } from "./types.ts";

/** The preview page of a document's bytes; too large or unreadable is refused. */
export async function docxPreview(bytes: Buffer, fileName: string): Promise<string> {
  if (bytes.length > DOCX_PREVIEW_MAX_BYTES) throw new FileError(413, "DOCX too large for preview (>10MB)");
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: bytes }, { externalFileAccess: false, convertImage: mammoth.images.dataUri })).value;
  } catch {
    throw new FileError(400, "Not a readable DOCX file");
  }
  return docxPreviewPage(html, fileName);
}
