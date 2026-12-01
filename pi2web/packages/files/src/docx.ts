// The DOCX preview: mammoth turns the document into HTML with images inline
// as data URIs and no access to files the document names. The page is served
// with a policy that runs nothing and loads nothing (see the files module).
import { basename } from "node:path";

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const STYLE = `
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
  @media (max-width: 720px) { body { padding: 0; background: #fff; } main { min-height: 100vh; padding: 28px 22px; box-shadow: none; } }
`;

/** The preview page of a DOCX file the caller authorized and size-checked. */
export async function docxPreviewHtml(buffer: Buffer, fileName: string): Promise<string> {
  const mammoth = await import("mammoth");
  const result = await mammoth.convertToHtml({ buffer }, { externalFileAccess: false, convertImage: mammoth.images.dataUri });
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${STYLE}</style>
</head>
<body>
<main>
<div class="file-title">${escapeHtml(basename(fileName))}</div>
${result.value}
</main>
</body>
</html>`;
}
