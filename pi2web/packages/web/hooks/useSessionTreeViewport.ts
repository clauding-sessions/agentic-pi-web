// The session tree's scroll box: its scroll position (read once a frame) and
// height for virtualizing the rows, and the width of a classic scrollbar,
// which the rows (and the files below the sessions) end beside.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export function useSessionTreeViewport(scrollRef: RefObject<HTMLDivElement | null>) {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const scrollFrameRef = useRef<number | null>(null);

  const handleScroll = useCallback(() => {
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const element = scrollRef.current;
      if (element) setScrollTop(element.scrollTop);
    });
  }, [scrollRef]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    // A classic scrollbar takes width on the right only; the rows read its
    // width so they end 6px in or on its gutter. The files below the
    // sessions read it from the sidebar's root, to end their keys and boxes
    // where the session times end; a tree with no box (under the archive
    // view, in a hidden tab) measures nothing and leaves it.
    const syncScrollbarWidth = () => {
      const width = `${Math.max(0, element.offsetWidth - element.clientWidth)}px`;
      element.style.setProperty("--session-tree-scrollbar", width);
      if (element.offsetWidth > 0) element.closest<HTMLElement>(".session-sidebar")?.style.setProperty("--session-tree-scrollbar", width);
    };
    syncScrollbarWidth();
    setViewportHeight(element.clientHeight);
    setScrollTop(element.scrollTop);
    if (typeof ResizeObserver === "undefined") return;
    // The gutter is reserved (scrollbar-gutter in sidebar.css), but its width
    // still changes with the pointer media query, which resizes the content box.
    const observer = new ResizeObserver(() => {
      syncScrollbarWidth();
      setViewportHeight(element.clientHeight);
      // Inside a hidden tab the height was 0; coming back, the position may
      // have changed without a scroll event.
      setScrollTop(element.scrollTop);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRef]);

  useEffect(() => () => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
  }, []);

  /** After the tree set scrollTop itself: keep the rendered window in step (the browser may have clamped it). */
  const syncScrollTop = useCallback(() => {
    const element = scrollRef.current;
    if (element) setScrollTop(element.scrollTop);
  }, [scrollRef]);

  return { scrollTop, viewportHeight, handleScroll, syncScrollTop };
}
