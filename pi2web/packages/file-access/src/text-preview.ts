// A text file's source view, in chunks: "Load more" continues at `nextOffset`.
// A chunk never ends inside a UTF-8 sequence or a UTF-16 surrogate pair.
import { open } from "node:fs/promises";
import { TEXT_PREVIEW_MAX_BYTES } from "@pi2web/shared/file-types";

export interface TextPreviewChunk {
  content: string;
  nextOffset: number;
  truncated: boolean;
  /** No text view: the viewer offers the download instead of decoded bytes. */
  binary: boolean;
}

// Git's own test (buffer_is_binary): a NUL among the first 8000 bytes.
// Invalid UTF-8 alone stays text, so a Latin-1 file still shows.
const BINARY_SNIFF_BYTES = 8000;

function utf8SequenceLength(byte: number): number {
  if ((byte & 0xe0) === 0xc0) return 2;
  if ((byte & 0xf0) === 0xe0) return 3;
  if ((byte & 0xf8) === 0xf0) return 4;
  return 1;
}

function utf16Of(header: Buffer): "utf-16le" | "utf-16be" | null {
  if (header[0] === 0xff && header[1] === 0xfe) return "utf-16le";
  if (header[0] === 0xfe && header[1] === 0xff) return "utf-16be";
  return null;
}

/** Reads the chunk at `offset` of the regular file `path` (`size` bytes). */
export async function readTextPreviewChunk(path: string, size: number, offset: number): Promise<TextPreviewChunk> {
  const length = Math.max(0, Math.min(TEXT_PREVIEW_MAX_BYTES + 1, size - offset));
  const buffer = Buffer.alloc(length);
  const header = Buffer.alloc(2);
  const handle = await open(path, "r");
  let bytesRead: number;
  try {
    await handle.read(header, 0, 2, 0);
    ({ bytesRead } = await handle.read(buffer, 0, length, offset));
  } finally {
    await handle.close();
  }
  const utf16 = utf16Of(header);
  // Only the start decides; Load more continues a file shown as text.
  // UTF-16 is full of NULs; its byte order mark keeps it text.
  if (offset === 0 && !utf16 && buffer.subarray(0, Math.min(bytesRead, BINARY_SNIFF_BYTES)).includes(0)) {
    return { content: "", nextOffset: 0, truncated: false, binary: true };
  }

  let end = Math.min(bytesRead, TEXT_PREVIEW_MAX_BYTES);
  if (offset + end < size && utf16) {
    end -= end % 2;
    const last = end >= 2 ? (utf16 === "utf-16le" ? buffer.readUInt16LE(end - 2) : buffer.readUInt16BE(end - 2)) : 0;
    if (last >= 0xd800 && last <= 0xdbff) end -= 2;
  } else if (offset + end < size) {
    let start = end;
    while (start > end - 3 && ((buffer[start] ?? 0) & 0xc0) === 0x80) start--;
    if (utf8SequenceLength(buffer[start] ?? 0) > end - start) end = start;
  }
  const nextOffset = offset + end;
  const content = utf16
    ? new TextDecoder(utf16, { ignoreBOM: true }).decode(buffer.subarray(offset === 0 ? 2 : 0, end))
    : buffer.toString("utf8", 0, end);
  return { content, nextOffset, truncated: nextOffset < size, binary: false };
}
