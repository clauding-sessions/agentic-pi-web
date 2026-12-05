// Whether the Diff view takes two columns: only when the viewer's own box is wide enough.

import { useLayoutEffect, useState } from "react";

/** Two code columns side by side, or one column; the chat's patch cards take the same two. */
export type DiffLayout = "split" | "stacked";

// Two columns where each still holds about 25 characters of code beside its
// gutter: the panel's default width on a desktop (42% of the window, at least
// 360px) has them, a phone's full-screen panel and one dragged narrow do not.
// Narrower, a split view wraps nearly every line of each column.
export const SPLIT_DIFF_MIN_WIDTH = 520;

/**
 * The diff layout the viewer's own box has room for. Its width, not the
 * window's: a desktop window can hold a file panel as narrow as a phone.
 */
export function useDiffLayout(box: HTMLElement | null): DiffLayout {
  const [layout, setLayout] = useState<DiffLayout>("stacked");
  useLayoutEffect(() => {
    if (!box) return;
    const update = () => setLayout(box.clientWidth >= SPLIT_DIFF_MIN_WIDTH ? "split" : "stacked");
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);
  return layout;
}
