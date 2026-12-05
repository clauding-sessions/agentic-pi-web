// Where a dropdown's trigger is on screen, for a panel fixed beside it. Set from the click that opens it, then
// followed while it is open: a phone keyboard shrinks the app height (useViewportHeight writes the root's style,
// sometimes with no viewport event) and moves the trigger.

import { useEffect, useState, type RefObject } from "react";

export interface TriggerRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
}

export function triggerRectOf(element: Element): TriggerRect {
  const rect = element.getBoundingClientRect();
  return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width };
}

export function useTriggerRect(rootRef: RefObject<HTMLElement | null>, open: boolean) {
  const [anchorRect, setAnchorRect] = useState<TriggerRect | null>(null);

  useEffect(() => {
    if (!open) return;
    const remeasure = () => {
      const trigger = rootRef.current?.querySelector("button");
      // A new object even for an unmoved trigger: the panel also reads the
      // visual viewport, which may have changed alone.
      if (trigger?.getBoundingClientRect().height) setAnchorRect(triggerRectOf(trigger));
    };
    const viewport = window.visualViewport;
    const rootObserver = new MutationObserver(remeasure);
    rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-keyboard-open"] });
    window.addEventListener("resize", remeasure);
    viewport?.addEventListener("resize", remeasure);
    viewport?.addEventListener("scroll", remeasure);
    return () => {
      rootObserver.disconnect();
      window.removeEventListener("resize", remeasure);
      viewport?.removeEventListener("resize", remeasure);
      viewport?.removeEventListener("scroll", remeasure);
    };
  }, [open, rootRef]);

  return [anchorRect, setAnchorRect] as const;
}
