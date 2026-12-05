// The URL a media or document preview loads, new on each load so the browser never shows an old picture.

import { useMemo } from "react";
import { fileUrl } from "@/lib/api/files";

// Each load of a media or document preview gets a URL new to this page. The
// browser shows an image it already holds for a URL again, whatever the
// response's Cache-Control, so a counter local to one viewer (1 on every mount)
// showed a closed and reopened tab's old picture.
let previewLoads = 0;

export function usePreviewUrl(filePath: string, type: "read" | "preview", sourceSessionId: string | null | undefined, bust: number): string {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new `bust` asks for a new load
  return useMemo(() => fileUrl(filePath, type, sourceSessionId, { v: ++previewLoads }), [filePath, type, sourceSessionId, bust]);
}
