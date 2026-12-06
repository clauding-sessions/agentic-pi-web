// Where a file opens: at the lines a link named (reading on chunk by chunk until the first of them is loaded), else
// at the scroll the tab saved. Once per opening, after the content and a restored Diff mode are in place.

import { type RefObject, useEffect } from "react";
import type { FileLineRange } from "@/lib/markdown/file-links";
import type { FileText } from "@/lib/api/files";
import type { FileViewerDisplayMode as DisplayMode, FileViewerState } from "@/lib/file-viewer/state";
import { scrollToSourceLines } from "@/lib/file-viewer/source-lines";

export function useScrollRestore({
  contentRef,
  viewerStateRef,
  scrollRestorePendingRef,
  data,
  loading,
  loadingMore,
  loadMore,
  error,
  lineCount,
  targetLines,
  displayMode,
  effectiveDisplayMode,
  requestedInitialDisplayMode,
  gitDiffResolved,
  hasGitDiff,
  isBinary,
  isDeletedDiff,
}: {
  contentRef: RefObject<HTMLDivElement | null>;
  viewerStateRef: RefObject<FileViewerState>;
  scrollRestorePendingRef: RefObject<boolean>;
  data: FileText | null;
  loading: boolean;
  loadingMore: boolean;
  loadMore: (offset: number) => void;
  error: string | null;
  /** Lines of the content loaded so far. */
  lineCount: number;
  targetLines: FileLineRange | undefined;
  displayMode: DisplayMode;
  effectiveDisplayMode: DisplayMode;
  requestedInitialDisplayMode: DisplayMode;
  gitDiffResolved: boolean;
  hasGitDiff: boolean;
  isBinary: boolean;
  isDeletedDiff: boolean;
}) {
  useEffect(() => {
    if (!scrollRestorePendingRef.current || loading) return;
    if (error && !isDeletedDiff) return;
    if (requestedInitialDisplayMode === "diff" && !gitDiffResolved) return;
    if (requestedInitialDisplayMode === "diff" && hasGitDiff && displayMode !== "diff") return;

    const content = contentRef.current;
    if (!content) return;

    // A link's lines take the place of the saved scroll. A line not loaded yet
    // waits for the chunks the effect below fetches; one past the end of the
    // file opens at the top.
    if (targetLines && effectiveDisplayMode === "source" && !isBinary) {
      if (scrollToSourceLines(content, targetLines)) {
        scrollRestorePendingRef.current = false;
        return;
      }
      if (data?.truncated) return;
    }

    content.scrollTop = viewerStateRef.current.scrollTop;
    content.scrollLeft = viewerStateRef.current.scrollLeft;
    scrollRestorePendingRef.current = false;
  }, [
    contentRef,
    viewerStateRef,
    scrollRestorePendingRef,
    data?.content,
    data?.truncated,
    displayMode,
    effectiveDisplayMode,
    error,
    gitDiffResolved,
    hasGitDiff,
    isBinary,
    isDeletedDiff,
    loading,
    requestedInitialDisplayMode,
    targetLines,
  ]);

  // Load more by itself until a link's first line is loaded whole. A chunk
  // that failed stops it: each failure ends `loadingMore`, which would fire
  // this again with the same offset, hundreds of requests a second.
  const targetLineLoaded = !targetLines || !data?.truncated || lineCount > targetLines.start;
  useEffect(() => {
    if (targetLineLoaded || error || !scrollRestorePendingRef.current || loadingMore || !data?.truncated) return;
    loadMore(data.nextOffset);
  }, [data, error, loadMore, loadingMore, scrollRestorePendingRef, targetLineLoaded]);
}
