// The whole of a large HTML file for its preview, while the source view still holds only its first chunks.

import { useEffect, useState } from "react";
import { HTML_PREVIEW_MAX_BYTES } from "@/lib/files/file-types";
import { downloadFileText, type FileText } from "@/lib/api/files";
import type { FileViewerDisplayMode as DisplayMode } from "@/lib/file-viewer/state";

export function useHtmlPreviewSource(
  filePath: string,
  sourceSessionId: string | null | undefined,
  data: FileText | null,
  displayMode: DisplayMode,
): { text?: string; error?: string } | null {
  const [htmlFull, setHtmlFull] = useState<{ text?: string; error?: string } | null>(null);

  // Large HTML: the source view loads 256 KB chunks, but a half document cannot
  // render, so the preview fetches the whole file once. A new `data` (watch
  // change, reload) refetches it; the previous page stays up meanwhile, so a
  // live change does not flash "Loading".
  const needsHtmlFull = displayMode === "preview"
    && data?.language === "html"
    && data.truncated
    && data.size <= HTML_PREVIEW_MAX_BYTES;
  useEffect(() => {
    if (!needsHtmlFull) {
      setHtmlFull(null);
      return;
    }
    const controller = new AbortController();
    downloadFileText(filePath, sourceSessionId, controller.signal)
      .then((text) => setHtmlFull({ text }))
      .catch((e) => {
        if (!controller.signal.aborted) setHtmlFull({ error: String(e) });
      });
    return () => controller.abort();
  }, [needsHtmlFull, data, filePath, sourceSessionId]);

  return htmlFull;
}
