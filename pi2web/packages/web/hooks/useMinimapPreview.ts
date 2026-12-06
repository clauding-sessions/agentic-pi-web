// The minimap's preview: shown while the pointer is over the rail or the
// preview (hidden a moment after it leaves, so it can cross the gap), never
// while locked off; the pointer's position along the rail picks the turn.
import { useCallback, useEffect, useRef, useState } from "react";
import { loadMinimapPreviewLocked, saveMinimapPreviewLocked } from "@/lib/transcript/minimap-preview-lock";

const PREVIEW_HIDE_DELAY = 250;

export function useMinimapPreview() {
  const [shown, setShown] = useState(false);
  const [locked, setLocked] = useState(loadMinimapPreviewLocked);
  /** Where the pointer is along the rail, 0 (top) to 1, while it is over it. */
  const [pointerRatio, setPointerRatio] = useState<number | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHide = useCallback(() => {
    if (!hideTimerRef.current) return;
    clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
  }, []);

  const show = useCallback(() => {
    if (locked) return;
    cancelHide();
    setShown(true);
  }, [cancelHide, locked]);

  const scheduleHide = useCallback(() => {
    cancelHide();
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      setShown(false);
      setPointerRatio(null);
    }, PREVIEW_HIDE_DELAY);
  }, [cancelHide]);

  const toggleLock = useCallback(() => {
    const next = !locked;
    setLocked(next);
    saveMinimapPreviewLocked(next);
    if (!next) return;
    cancelHide();
    setShown(false);
    setPointerRatio(null);
  }, [cancelHide, locked]);

  useEffect(() => () => cancelHide(), [cancelHide]);

  return { shown, locked, pointerRatio, setPointerRatio, show, scheduleHide, toggleLock };
}
