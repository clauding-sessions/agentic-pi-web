// Opening a search hit in the chat: the hit's message is found (one older page is loaded when it is
// not among the loaded ones), the window widened to it, then it scrolls into view and flashes.
import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import type { AgentSessionController } from "@/hooks/useAgentSession";
import { captureScrollDistance } from "@/lib/transcript/chat-lazy-load";
import type { AgentMessage } from "@/lib/types";
import type { HistoryWindow } from "./useHistoryWindow";

export interface SearchTarget {
  sessionId: string;
  entryId: string;
  blockIndex?: number;
}

interface Options {
  searchTarget: SearchTarget | null | undefined;
  onSearchTargetHandled?: (target: { sessionId: string; entryId: string }) => void;
  loading: boolean;
  /** A run or a command is under way: no older page is loaded then. */
  busy: boolean;
  messages: AgentMessage[];
  entryIds: readonly (string | undefined)[];
  history: HistoryWindow;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  scrollToMessage: AgentSessionController["scrollToMessage"];
}

export function useSearchTargetScroll({ searchTarget, onSearchTargetHandled, loading, busy, messages, entryIds, history, scrollContainerRef, scrollToMessage }: Options) {
  const { historyRef, loadingOlderRef, prevScrollDistanceRef, loadOlderPage, showAtLeast } = history;
  const [pending, setPending] = useState<SearchTarget | null>(null);
  const message = messages[entryIds.indexOf(pending?.entryId ?? "")];
  // The block the hit is in: the given one, else an assistant message's first text.
  const block = message?.role === "assistant"
    ? (pending?.blockIndex === undefined
      ? message.content.find((entry) => entry.type === "text")
      : message.content[pending.blockIndex])
    : undefined;

  useEffect(() => {
    if (!searchTarget || loading) return;
    const controller = new AbortController();
    const locate = async () => {
      const loaded = historyRef.current;
      let found = loaded.entryIds.includes(searchTarget.entryId);
      if (!found && !busy && loaded.hasEarlierMessages && loaded.historyCursor && !loadingOlderRef.current) {
        loadingOlderRef.current = true;
        const container = scrollContainerRef.current;
        if (container) prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
        // ponytail: one extra page of 200 entries; deeper or other-branch hits just open the session.
        const context = await loadOlderPage(searchTarget.sessionId, loaded.historyCursor, { tail: 200, signal: controller.signal });
        loadingOlderRef.current = false;
        found = Boolean(context?.entryIds.includes(searchTarget.entryId));
      }
      if (controller.signal.aborted) return;
      if (found) {
        prevScrollDistanceRef.current = null;
        showAtLeast((historyRef.current.entryIds.length + 200) * 2);
        setPending(searchTarget);
      } else {
        onSearchTargetHandled?.(searchTarget);
      }
    };
    void locate();
    return () => controller.abort();
  }, [searchTarget, loading, busy, loadOlderPage, onSearchTargetHandled, scrollContainerRef, historyRef, loadingOlderRef, prevScrollDistanceRef, showAtLeast]);

  useLayoutEffect(() => {
    if (!pending || pending !== searchTarget) return;
    const selector = `[data-entry-id="${CSS.escape(pending.entryId)}"]`;
    const element = scrollContainerRef.current?.querySelector<HTMLElement>(message?.role === "user" ? selector : `${selector} [data-search-target]`);
    if (element) {
      scrollToMessage(element);
      element.animate([
        { backgroundColor: "var(--bg-selected)" },
        { backgroundColor: "transparent" },
      ], { duration: 2500 });
    }
    setPending(null);
    onSearchTargetHandled?.(pending);
  }, [pending, searchTarget, message, scrollContainerRef, scrollToMessage, onSearchTargetHandled]);

  /** The hit being scrolled to, and the block it is in. */
  return pending ? { entryId: pending.entryId, block } : null;
}
