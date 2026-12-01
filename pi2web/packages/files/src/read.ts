// Reading an authorized file: opened by its real path without following a
// link at the last step (one swapped in after the check is refused), only a
// regular file, and the size from the open descriptor, never a second stat.
import { constants, type Stats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { TEXT_PREVIEW_MAX_BYTES } from "@pi2web/shared/file-types";
import { FileError, errnoCode } from "./errors.ts";

export interface OpenFile {
  handle: FileHandle;
  stat: Stats;
}

/** Opens `realPath` read-only; the caller closes the handle. */
export async function openRegularFile(realPath: string): Promise<OpenFile> {
  let handle: FileHandle;
  try {
    // O_NONBLOCK: a FIFO put in its place must not hang the open.
    handle = await open(realPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT") throw new FileError(404, "Not found");
    if (code === "ELOOP") throw new FileError(403, "Access denied");
    if (code === "EACCES" || code === "EPERM") throw new FileError(403, "Permission denied");
    throw error;
  }
  const stat = await handle.stat();
  if (!stat.isFile()) {
    await handle.close();
    throw new FileError(400, "Not a file");
  }
  return { handle, stat };
}

export type ByteRange = { start: number; end: number };

/**
 * A `Range: bytes=…` header against a file of `size` bytes: undefined for no
 * header, "invalid" for one that cannot be served (416), else the inclusive
 * range. One range only; `bytes=-N` is the last N bytes.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | "invalid" | undefined {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return "invalid";
  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : size - 1;
  if (!match[1]) {
    start = Math.max(size - end, 0);
    end = size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

export interface TextPreviewChunk {
  content: string;
  nextOffset: number;
  truncated: boolean;
  /** No text preview: the viewer offers the download instead. */
  binary: boolean;
}

// Git's own test (buffer_is_binary): a NUL byte among the first 8000 bytes.
// Invalid UTF-8 alone stays text, so a Latin-1 file still shows.
const BINARY_SNIFF_BYTES = 8000;

function utf8SequenceLength(byte: number): number {
  if ((byte & 0xe0) === 0xc0) return 2;
  if ((byte & 0xf0) === 0xe0) return 3;
  if ((byte & 0xf8) === 0xf0) return 4;
  return 1;
}

function hasUtf16Bom(buffer: Buffer, length: number): boolean {
  return length >= 2 && ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff));
}

/** Up to 256 KiB of text from `offset`, cut at a character boundary; "Load more" asks for the next. */
export async function readTextPreview(file: OpenFile, offset: number): Promise<TextPreviewChunk> {
  const size = file.stat.size;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > size) throw new FileError(400, "Invalid text preview offset");
  const length = Math.min(TEXT_PREVIEW_MAX_BYTES + 1, size - offset);
  const buffer = Buffer.alloc(length);
  const header = Buffer.alloc(2);
  await file.handle.read(header, 0, 2, 0);
  const { bytesRead } = await file.handle.read(buffer, 0, length, offset);

  // Only the start decides; Load more continues a file shown as text.
  if (offset === 0 && !hasUtf16Bom(buffer, bytesRead) && buffer.subarray(0, Math.min(bytesRead, BINARY_SNIFF_BYTES)).includes(0)) {
    return { content: "", nextOffset: 0, truncated: false, binary: true };
  }

  let end = Math.min(bytesRead, TEXT_PREVIEW_MAX_BYTES);
  const utf16 = header[0] === 0xff && header[1] === 0xfe ? "utf-16le" : header[0] === 0xfe && header[1] === 0xff ? "utf-16be" : null;
  if (utf16 && offset + end < size) {
    end -= end % 2;
    const last = utf16 === "utf-16le" ? buffer.readUInt16LE(end - 2) : buffer.readUInt16BE(end - 2);
    if (last >= 0xd800 && last <= 0xdbff) end -= 2;
  } else if (!utf16 && offset + end < size) {
    let start = end;
    while (start > end - 3 && ((buffer[start] ?? 0) & 0xc0) === 0x80) start--;
    if (utf8SequenceLength(buffer[start] ?? 0) > end - start) end = start;
  }
  const nextOffset = offset + end;
  return {
    content: utf16 ? new TextDecoder(utf16, { ignoreBOM: true }).decode(buffer.subarray(offset === 0 ? 2 : 0, end)) : buffer.toString("utf8", 0, end),
    nextOffset,
    truncated: nextOffset < size,
    binary: false,
  };
}

// The source view highlights each language with the Prism grammar of that
// name; a name it lacks renders plain. "html" and "markdown" also turn on the
// viewer's Preview, so templates that are not pages take "markup". `.m` stays
// plain: Objective-C and MATLAB both use it.
const EXT_TO_LANGUAGE: Record<string, string> = {
  ts: "typescript", tsx: "tsx", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "jsx", mjs: "javascript", cjs: "javascript",
  py: "python", rb: "ruby", php: "php", lua: "lua", pl: "perl", r: "r",
  go: "go", rs: "rust", java: "java", kt: "kotlin", kts: "kotlin", swift: "swift",
  scala: "scala", groovy: "groovy", gradle: "groovy", dart: "dart", zig: "zig",
  c: "c", cpp: "cpp", h: "c", hpp: "cpp", cs: "csharp", mm: "objectivec",
  ex: "elixir", exs: "elixir", hs: "haskell", ml: "ocaml", clj: "clojure", nix: "nix",
  html: "html", htm: "html", vue: "markup", svelte: "markup", astro: "markup",
  css: "css", scss: "scss", less: "less",
  json: "json", jsonl: "json", yaml: "yaml", yml: "yaml",
  toml: "toml", ini: "ini", cfg: "ini", properties: "properties",
  xml: "xml", md: "markdown", mdx: "markdown", tex: "latex",
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash",
  ps1: "powershell", psm1: "powershell", bat: "batch", cmd: "batch",
  sql: "sql", graphql: "graphql", gql: "graphql", proto: "protobuf",
  dockerfile: "dockerfile", tf: "hcl", hcl: "hcl", diff: "diff", patch: "diff",
  env: "bash", gitignore: "bash", txt: "text",
  pdf: "pdf", docx: "word",
};

export function languageOf(filePath: string): string {
  const base = basename(filePath).toLowerCase();
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === ".env" || base.startsWith(".env.")) return "bash";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  const ext = base.split(".").pop() ?? "";
  return Object.hasOwn(EXT_TO_LANGUAGE, ext) ? (EXT_TO_LANGUAGE[ext] ?? "text") : "text";
}
