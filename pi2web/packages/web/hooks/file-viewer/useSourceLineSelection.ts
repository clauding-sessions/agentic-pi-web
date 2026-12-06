// The source lines selected in the viewer, for the toolbar's mention button, and Cmd/Ctrl+I, which mentions them in
// the chat. Only while the Source view shows and the page can take a line mention.

import { type RefObject, useCallback, useEffect, useState } from "react";
import { getRelativeFilePath } from "@/lib/files/file-paths";
import type { FileViewerDisplayMode as DisplayMode } from "@/lib/file-viewer/state";
import { getSelectedSourceLineRange, type SelectedLineRange } from "@/lib/file-viewer/source-lines";

export function useSourceLineSelection({
  contentRef,
  content,
  displayMode,
  filePath,
  cwd,
  onMentionLines,
}: {
  contentRef: RefObject<HTMLDivElement | null>;
  /** The content on screen; a new one ends the selection. */
  content: string | undefined;
  displayMode: DisplayMode;
  filePath: string;
  cwd: string | undefined;
  onMentionLines: ((relativePath: string, startLine: number, endLine: number) => void) | undefined;
}) {
  const [selectedLineRange, setSelectedLineRange] = useState<SelectedLineRange | null>(null);

  useEffect(() => {
    const updateSelectedLineRange = () => {
      const root = contentRef.current;
      setSelectedLineRange((current) => {
        const next = onMentionLines && displayMode === "source" && root
          ? getSelectedSourceLineRange(root, window.getSelection())
          : null;
        // Skip no-op updates: selectionchange fires continuously while dragging,
        // and a fresh-but-equal range object would re-render the whole viewer.
        if (current === null && next === null) return current;
        if (current && next && current.startLine === next.startLine && current.endLine === next.endLine) return current;
        return next;
      });
    };

    updateSelectedLineRange();
    if (!onMentionLines || displayMode !== "source") return;

    document.addEventListener("selectionchange", updateSelectedLineRange);
    return () => document.removeEventListener("selectionchange", updateSelectedLineRange);
  }, [contentRef, content, displayMode, onMentionLines]);

  const mentionLineRange = useCallback((lineRange: SelectedLineRange | null) => {
    if (!onMentionLines || !lineRange) return;
    onMentionLines(
      getRelativeFilePath(filePath, cwd),
      lineRange.startLine,
      lineRange.endLine,
    );
  }, [cwd, filePath, onMentionLines]);

  useEffect(() => {
    if (!onMentionLines || displayMode !== "source") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.key.toLowerCase() !== "i" || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey) return;

      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;

      const root = contentRef.current;
      const lineRange = root ? getSelectedSourceLineRange(root, window.getSelection()) : null;
      if (!lineRange) return;

      event.preventDefault();
      mentionLineRange(lineRange);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [contentRef, displayMode, mentionLineRange, onMentionLines]);

  return { selectedLineRange, mentionLineRange };
}
