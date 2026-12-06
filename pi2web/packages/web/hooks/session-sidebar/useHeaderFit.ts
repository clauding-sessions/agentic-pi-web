import { useCallback, useLayoutEffect, type RefObject } from "react";

/**
 * How much of the toolbar row's labels fit (`data-fit`, app/sidebar.css):
 * all (0), New's + alone (1), then the tabs' icons alone, or below the
 * sessions the brand's versions in a smaller type (2): the brand itself is
 * never cut. Measured, not a fixed width, since the labels' widths change
 * with the language; on the row itself, before paint, again whenever it
 * resizes or `labels` change. The returned fit is for what the row's size
 * does not show: the brand's text changing its width.
 */
export function useHeaderFit(ref: RefObject<HTMLElement | null>, labels: string): () => void {
  const fit = useCallback(() => {
    const header = ref.current;
    if (!header) return;
    for (const level of ["0", "1", "2"]) {
      header.dataset.fit = level;
      if (header.scrollWidth <= header.clientWidth) return;
    }
  }, [ref]);
  useLayoutEffect(() => {
    const header = ref.current;
    if (!header) return;
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(header);
    return () => observer.disconnect();
  }, [ref, fit, labels]);
  return fit;
}
