// A text file's preview, 256 KiB at a time ("Load more" asks for the next
// offset). Chunks end on a whole UTF-8 or UTF-16 character.
import type { FileHandle } from "node:fs/promises";
import { TEXT_PREVIEW_MAX_BYTES } from "./types.ts";

export interface TextPreviewChunk {
  content: string;
  nextOffset: number;
  truncated: boolean;
  /** No text preview: the viewer offers the download instead of decoded bytes. */
  binary: boolean;
}

// Git's own test (buffer_is_binary): a NUL byte among the first 8000 bytes.
// Invalid UTF-8 alone stays text, so a Latin-1 file still shows as before.
const BINARY_SNIFF_BYTES = 8000;

function utf8SequenceLength(byte: number): number {
  if ((byte & 0xe0) === 0xc0) return 2;
  if ((byte & 0xf0) === 0xe0) return 3;
  if ((byte & 0xf8) === 0xf0) return 4;
  return 1;
}

function hasUtf16Bom(buffer: Buffer): "utf-16le" | "utf-16be" | null {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return "utf-16le";
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return "utf-16be";
  return null;
}

function looksBinary(buffer: Buffer, length: number): boolean {
  // UTF-16 text is full of NULs; a byte order mark keeps its text view.
  if (length >= 2 && hasUtf16Bom(buffer)) return false;
  return buffer.subarray(0, Math.min(length, BINARY_SNIFF_BYTES)).includes(0);
}

/** Reads from an open handle, so the file checked is the file read. */
export async function readTextPreviewChunk(handle: FileHandle, fileSize: number, offset: number): Promise<TextPreviewChunk> {
  const length = Math.max(0, Math.min(TEXT_PREVIEW_MAX_BYTES + 1, fileSize - offset));
  const buffer = Buffer.alloc(length);
  const header = Buffer.alloc(2);
  await handle.read(header, 0, 2, 0);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);

  // Only the start of a file decides; Load more continues a file shown as text.
  if (offset === 0 && looksBinary(buffer, bytesRead)) {
    return { content: "", nextOffset: 0, truncated: false, binary: true };
  }

  let end = Math.min(bytesRead, TEXT_PREVIEW_MAX_BYTES);
  const utf16 = hasUtf16Bom(header);
  if (utf16 && offset + end < fileSize) {
    end -= end % 2;
    const last = utf16 === "utf-16le" ? buffer.readUInt16LE(end - 2) : buffer.readUInt16BE(end - 2);
    if (last >= 0xd800 && last <= 0xdbff) end -= 2;
  } else if (!utf16 && offset + end < fileSize) {
    let sequenceStart = end;
    while (sequenceStart > end - 3 && ((buffer[sequenceStart] ?? 0) & 0xc0) === 0x80) sequenceStart--;
    if (utf8SequenceLength(buffer[sequenceStart] ?? 0) > end - sequenceStart) end = sequenceStart;
  }
  const nextOffset = offset + end;
  return {
    content: utf16
      ? new TextDecoder(utf16, { ignoreBOM: true }).decode(buffer.subarray(offset === 0 ? 2 : 0, end))
      : buffer.toString("utf8", 0, end),
    nextOffset,
    truncated: nextOffset < fileSize,
    binary: false,
  };
}
