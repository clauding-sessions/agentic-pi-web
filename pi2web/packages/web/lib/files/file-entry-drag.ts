/**
 * What an explorer row carries while dragged, under its own type so a drop
 * tells it from a file or text from another app: its path, and the @ mention
 * the composer inserts when it lands there.
 */
export const FILE_ENTRY_DRAG_MIME = "application/x-pi-web-file";

export function fileEntryDragData(path: string, mention: string): string {
  return JSON.stringify({ path, mention });
}

interface DragSource {
  types: readonly string[];
  getData(format: string): string;
}

/** The dragged row's @ mention, or null when this drag is not an explorer row. */
export function readFileEntryMention(dataTransfer: DragSource): string | null {
  if (!dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) return null;
  try {
    const parsed = JSON.parse(dataTransfer.getData(FILE_ENTRY_DRAG_MIME)) as { mention?: unknown };
    return typeof parsed.mention === "string" && parsed.mention ? parsed.mention : null;
  } catch {
    return null;
  }
}
