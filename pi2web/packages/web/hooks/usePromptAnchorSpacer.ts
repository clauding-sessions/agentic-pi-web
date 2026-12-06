// While a run answers a new prompt, the prompt stays at the top of the view: a spacer under the
// transcript adds the room the answer does not fill yet, measured again as the answer grows.
import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { getPromptAnchorSpacerHeight } from "@/lib/transcript/chat-lazy-load";

interface Options {
  /** The anchor holds: a run answers the prompt just sent. */
  active: boolean;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  lastUserMsgRef: RefObject<HTMLDivElement | null>;
  /** Changes when a message is added. */
  messageCount: number;
  scrollUserMsgToTop: () => void;
}

export function usePromptAnchorSpacer({ active, scrollContainerRef, contentRef, lastUserMsgRef, messageCount, scrollUserMsgToTop }: Options) {
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const heightRef = useRef(0);
  const frameRef = useRef<number | null>(null);
  const adjustedRef = useRef(false);
  const updateRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const spacer = spacerRef.current;
    if (!active) {
      updateRef.current = null;
      heightRef.current = 0;
      adjustedRef.current = false;
      if (spacer) spacer.style.height = "";
      return;
    }

    const container = scrollContainerRef.current;
    const content = contentRef.current;
    const userMessage = lastUserMsgRef.current;
    if (!container || !content || !userMessage || !spacer) return;

    let disposed = false;
    const update = () => {
      if (
        disposed
        || scrollContainerRef.current !== container
        || contentRef.current !== content
        || lastUserMsgRef.current !== userMessage
        || spacerRef.current !== spacer
      ) return;

      const containerTop = container.getBoundingClientRect().top;
      const userMessageTop = userMessage.getBoundingClientRect().top - containerTop + container.scrollTop;
      const targetTop = Math.max(0, userMessageTop - 16);
      const contentEnd = spacer.getBoundingClientRect().top - containerTop + container.scrollTop;
      const height = getPromptAnchorSpacerHeight(targetTop, contentEnd, container.clientHeight);

      const initial = !adjustedRef.current;
      const needsInitialAdjustment = initial && height > 0;
      if (initial) adjustedRef.current = true;
      if (height === heightRef.current) return;

      heightRef.current = height;
      spacer.style.height = height > 0 ? `${height}px` : "";
      if (needsInitialAdjustment) scrollUserMsgToTop();
    };

    updateRef.current = update;
    const scheduleMeasure = () => {
      if (disposed || frameRef.current !== null) return;
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        update();
      });
    };

    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleMeasure);
    observer?.observe(container);
    observer?.observe(content);
    observer?.observe(userMessage);
    return () => {
      disposed = true;
      if (updateRef.current === update) updateRef.current = null;
      observer?.disconnect();
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [active, contentRef, lastUserMsgRef, messageCount, scrollContainerRef, scrollUserMsgToTop]);

  /** Measures again now: after each streamed chunk is in the DOM, and when the bubble comes or goes. */
  const update = useCallback(() => {
    updateRef.current?.();
  }, []);

  return { spacerRef, update };
}
