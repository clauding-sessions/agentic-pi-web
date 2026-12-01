// DOCX preview: the document converted to HTML by mammoth, in a worker with a
// heap limit and a deadline, then wrapped in a page. The route serves it with
// a policy that runs no script and loads nothing but data: images.
import { Worker } from "node:worker_threads";
import { DOCX_PREVIEW_MAX_BYTES } from "@pi2web/shared/file-types";
import { FileError } from "./errors.ts";
import type { OpenFile } from "./read.ts";

const WORKER_HEAP_MB = 256;
const WORKER_TIMEOUT_MS = 30_000;
/** At most this many conversions at once; each may take a worker's heap. */
const MAX_CONCURRENT = 2;
let running = 0;

export async function convertDocx(file: OpenFile, workerUrl: URL = new URL("./docx-worker.ts", import.meta.url)): Promise<string> {
  if (file.stat.size > DOCX_PREVIEW_MAX_BYTES) throw new FileError(413, "DOCX too large for preview (>10MB)");
  if (running >= MAX_CONCURRENT) throw new FileError(503, "Too many previews at once; try again");
  running++;
  try {
    const bytes = new Uint8Array(file.stat.size);
    const { bytesRead } = await file.handle.read(bytes, 0, bytes.length, 0);
    return await new Promise<string>((resolve, reject) => {
      const worker = new Worker(workerUrl, {
        workerData: { bytes: bytes.subarray(0, bytesRead) },
        resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB, maxYoungGenerationSizeMb: 32 },
        stdout: true,
        stderr: true,
      });
      const timer = setTimeout(() => void worker.terminate(), WORKER_TIMEOUT_MS);
      let settled = false;
      const settle = (run: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        run();
      };
      worker.once("message", (html: unknown) => settle(() => (typeof html === "string" ? resolve(html) : reject(new FileError(500, "Could not preview this document")))));
      worker.once("error", () => settle(() => reject(new FileError(400, "Could not preview this document"))));
      worker.once("exit", () => settle(() => reject(new FileError(400, "Could not preview this document"))));
    });
  } finally {
    running--;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The converted body in a page that looks like paper. */
export function docxPreviewPage(bodyHtml: string, fileName: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light; }
  html, body { margin: 0; min-height: 100%; background: #eef1f5; color: #171717; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 28px; }
  main { box-sizing: border-box; max-width: 840px; min-height: calc(100vh - 56px); margin: 0 auto; padding: 56px 64px; background: #fff; box-shadow: 0 8px 28px rgba(15, 23, 42, 0.14); }
  .file-title { margin: 0 0 28px; padding-bottom: 10px; border-bottom: 1px solid #e5e7eb; color: #6b7280; font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; word-break: break-word; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.1em 0 0.45em; color: #111827; }
  p { margin: 0.65em 0; line-height: 1.7; }
  table { border-collapse: collapse; max-width: 100%; margin: 1em 0; }
  th, td { border: 1px solid #d1d5db; padding: 6px 9px; vertical-align: top; }
  img { max-width: 100%; height: auto; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; }
  a { color: #2563eb; }
  @media (max-width: 720px) {
    body { padding: 0; background: #fff; }
    main { min-height: 100vh; padding: 28px 22px; box-shadow: none; }
  }
</style>
</head>
<body>
<main>
<div class="file-title">${escapeHtml(fileName)}</div>
${bodyHtml}
</main>
</body>
</html>`;
}
