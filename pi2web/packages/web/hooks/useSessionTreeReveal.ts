// Where the session tree scrolls and puts focus after its rows change under
// the user: "show more" / "show less", and the parent's reveal requests
// (SessionTreeReveal). Focus waits until a commit has its row mounted.
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { type RevealMisses, revealScrollTop, revealStep } from "@/lib/session-tree/layout";
import { PINNED_MORE_KEY, type SessionTreeReveal, type SidebarRow } from "@/lib/session-tree/types";

/** What the tree's parent is told; read at event time, so new callbacks need no re-render. */
export interface SessionTreeRevealActions {
  onShowMore(key: string): void;
  onShowLess(key: string): void;
  onRevealHandled?(id: number): void;
}

interface FocusRequest {
  rowKey: string;
  fallbackKey: string;
  tries: number;
  /** A reveal's rule for focus that is still on the page (see SessionTreeReveal). */
  takeFocusFrom?: (active: Element) => boolean;
}

export function useSessionTreeReveal({ rows, offsets, scrollRef, syncScrollTop, reveal, actions }: {
  rows: readonly SidebarRow[];
  offsets: readonly number[];
  scrollRef: RefObject<HTMLDivElement | null>;
  syncScrollTop: () => void;
  reveal: SessionTreeReveal | null | undefined;
  actions: RefObject<SessionTreeRevealActions>;
}) {
  // The last reveal request handled (scrolled to, or dropped), ignored from
  // then on, until the parent's answer to onRevealHandled arrives.
  const [handledRevealId, setHandledRevealId] = useState<number | null>(null);
  const pendingReveal = reveal && reveal.id !== handledRevealId ? reveal : null;

  // "Show more" / "show less" change the rows under the pointer. After "show
  // less" the list can shrink by hundreds of pixels, and after a keyboard
  // "show more" the focused button moves 20 rows down: either way the more
  // row is scrolled back into view. The button a keyboard user was on may be
  // the one that disappears (the last "show more", any "show less"), or the
  // whole row may go; focus then moves to what remains of the row, else to
  // the group or pinned header. Focus waits in its own ref until a commit has
  // the target mounted, so a second rows change in between cannot drop it.
  const pendingMoreRef = useRef<{ rowKey: string; fallbackKey: string; focus: boolean; scroll: boolean } | null>(null);
  const focusRequestRef = useRef<FocusRequest | null>(null);

  const handleMoreAction = useCallback((rowKey: string, key: string, action: "more" | "less", button: HTMLElement) => {
    const focus = document.activeElement === button;
    const keyboard = focus && button.matches(":focus-visible");
    const fallbackKey = key === PINNED_MORE_KEY ? "pinned-header" : `group:${key}`;
    pendingMoreRef.current = { rowKey, fallbackKey, focus, scroll: action === "less" || keyboard };
    if (action === "more") actions.current.onShowMore(key);
    else actions.current.onShowLess(key);
  }, [actions]);

  useLayoutEffect(() => {
    const pending = pendingMoreRef.current;
    if (!pending) return;
    pendingMoreRef.current = null;
    const element = scrollRef.current;
    let index = rows.findIndex((row) => row.key === pending.rowKey);
    if (index < 0) index = rows.findIndex((row) => row.key === pending.fallbackKey);
    if (pending.scroll && element && index >= 0) {
      const next = revealScrollTop(offsets, index, element.scrollTop, element.clientHeight);
      if (next !== null) element.scrollTop = next;
      syncScrollTop();
    }
    if (pending.focus) focusRequestRef.current = { rowKey: pending.rowKey, fallbackKey: pending.fallbackKey, tries: 0 };
  }, [rows, offsets, scrollRef, syncScrollTop]);

  // A reveal request: scrolled to once its row is in the rows (it is kept
  // mounted meanwhile, so focus can go to it in the same commit), or dropped.
  // Its age is checked on every look, so a late one is dropped even when its
  // row has just turned up, and a tree mounted after it has gone stale.
  const revealMissesRef = useRef<RevealMisses | null>(null);
  useLayoutEffect(() => {
    if (!pendingReveal) return;
    const index = rows.findIndex((row) => row.key === pendingReveal.rowKey);
    const step = revealStep(revealMissesRef.current, pendingReveal, index >= 0, Date.now());
    revealMissesRef.current = step.misses;
    if (step.action === "wait") return;
    if (step.action === "reveal") {
      const element = scrollRef.current;
      // A tree in a hidden tab has no box to scroll: it gets its saved position back when shown.
      if (element && element.getClientRects().length > 0) {
        const next = revealScrollTop(offsets, index, element.scrollTop, element.clientHeight, pendingReveal.block);
        if (next !== null) element.scrollTop = next;
        syncScrollTop();
      }
      if (pendingReveal.takeFocusFrom) {
        focusRequestRef.current = { rowKey: pendingReveal.rowKey, fallbackKey: pendingReveal.rowKey, tries: 0, takeFocusFrom: pendingReveal.takeFocusFrom };
      }
    }
    setHandledRevealId(pendingReveal.id);
    actions.current.onRevealHandled?.(pendingReveal.id);
  }, [pendingReveal, rows, offsets, scrollRef, syncScrollTop, actions]);

  return {
    /** The row a reveal waits for: kept mounted until it is handled. */
    pendingRevealKey: pendingReveal?.rowKey ?? null,
    handleMoreAction,
    focusRequestRef,
  };
}

/**
 * Puts focus on the row a request names once it is mounted (its "show more",
 * else its first control, else its fallback header's), each time the
 * rendered rows change, giving up after a few commits.
 */
export function useRowFocusRequest(
  focusRequestRef: RefObject<FocusRequest | null>,
  scrollRef: RefObject<HTMLDivElement | null>,
  renderedRows: unknown,
) {
  useLayoutEffect(() => {
    const target = focusRequestRef.current;
    if (!target) return;
    const active = document.activeElement;
    // Focus that survived (the clicked button is still there) stays put,
    // unless a reveal may take it from where it is.
    if (active && active !== document.body && document.contains(active) && !target.takeFocusFrom?.(active)) {
      focusRequestRef.current = null;
      return;
    }
    const root = scrollRef.current;
    const rowElement = (key: string) => root?.querySelector(`[data-row-key="${CSS.escape(key)}"]`) ?? null;
    const row = rowElement(target.rowKey);
    // A saved session row's first control is its link, the others' a button.
    const button = row?.querySelector<HTMLElement>("[data-more-action=\"more\"]")
      ?? row?.querySelector<HTMLElement>("a[href], button")
      ?? rowElement(target.fallbackKey)?.querySelector<HTMLElement>("a[href], button");
    if (button) {
      button.focus({ preventScroll: true });
      focusRequestRef.current = null;
    } else if (++target.tries > 2) {
      focusRequestRef.current = null;
    }
  }, [focusRequestRef, scrollRef, renderedRows]);
}
