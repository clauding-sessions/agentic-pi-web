// The chat minimap's nodes: measured from the chat (throttled, on resize and
// as messages arrive), the turn being read, and scrolling to a turn, an answer
// or a heading — paging older history in first when it is not on the page.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  MAX_NODE_GAP,
  MINIMAP_FOCUS_RATIO,
  activeNodeAt,
  createTurnNodes,
  isTargetRendered,
  layoutNodes,
  measureTurns,
  minimapTargetTop,
  nearestNodeAt,
  type MinimapTarget,
  type NodeInfo,
  type NodeLayout,
} from "@/lib/transcript/chat-minimap";
import type { AgentMessage } from "@/lib/types";

const MEASURE_THROTTLE_MS = 150;
/** After a click the clicked turn stays active while the smooth scroll passes the others. */
const NAVIGATION_ACTIVE_LOCK_MS = 1600;
/** The chat is long enough to need a minimap: it scrolls by more than this. */
const MIN_SCROLLABLE_PX = 20;

/** Scrolls the chat so content `top` px down sits at the reading position. */
function scrollToTop(scrollEl: HTMLElement, top: number, behavior: ScrollBehavior) {
  scrollEl.scrollTo({ top: Math.max(0, top - scrollEl.clientHeight * MINIMAP_FOCUS_RATIO), behavior });
}

export interface MinimapNodesOptions {
  messages: AgentMessage[];
  getStreamingMessage: () => Partial<AgentMessage> | null;
  scrollContainer: RefObject<HTMLDivElement | null>;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  turnAnchors: readonly boolean[];
  /** Pages the older history in; the navigation waiting for it completes on the next measure. */
  onRevealHistory: () => void;
}

export function useMinimapNodes({ messages, getStreamingMessage, scrollContainer, messageRefs, turnAnchors, onRevealHistory }: MinimapNodesOptions) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [allNodes, setAllNodes] = useState<NodeInfo[]>([]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [minimapHeight, setMinimapHeight] = useState(600);
  const allNodesRef = useRef<NodeInfo[]>([]);
  const activeNodeLockRef = useRef<{ index: number; until: number } | null>(null);
  const pendingNavigationRef = useRef<{ nodeIndex: number; target: MinimapTarget } | null>(null);
  const measureThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const turnAnchorsRef = useRef(turnAnchors);
  turnAnchorsRef.current = turnAnchors;

  const layout = useMemo(() => layoutNodes(allNodes, minimapHeight), [allNodes, minimapHeight]);
  const layoutRef = useRef<NodeLayout>({ nodes: [], gap: MAX_NODE_GAP, fillsHeight: false });
  layoutRef.current = layout;

  const lockActiveNode = useCallback((index: number) => {
    activeNodeLockRef.current = { index, until: Date.now() + NAVIGATION_ACTIVE_LOCK_MS };
    setActiveIndex(index);
  }, []);

  const syncActiveNode = useCallback((scrollEl: HTMLDivElement, nodes: NodeInfo[]) => {
    const lock = activeNodeLockRef.current;
    if (lock && Date.now() < lock.until) {
      setActiveIndex(lock.index);
      return;
    }
    activeNodeLockRef.current = null;
    setActiveIndex(activeNodeAt(nodes, scrollEl.scrollTop + scrollEl.clientHeight * MINIMAP_FOCUS_RATIO));
  }, []);

  const updateScroll = useCallback(() => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    setVisible(scrollEl.scrollHeight - scrollEl.clientHeight > MIN_SCROLLABLE_PX);
    syncActiveNode(scrollEl, allNodesRef.current);
  }, [scrollContainer, syncActiveNode]);

  const measureNodes = useCallback(() => {
    if (measureThrottleRef.current) return;
    measureThrottleRef.current = setTimeout(() => {
      measureThrottleRef.current = null;
      const scrollEl = scrollContainer.current;
      const minimapEl = containerRef.current;
      if (!scrollEl || !minimapEl) return;
      const streaming = getStreamingMessage();
      const all = streaming ? [...messagesRef.current, streaming] : messagesRef.current;
      const nextNodes = createTurnNodes(measureTurns(all, turnAnchorsRef.current, messageRefs.current, scrollEl));
      setMinimapHeight(minimapEl.clientHeight);
      allNodesRef.current = nextNodes;
      setAllNodes(nextNodes);
      setVisible(scrollEl.scrollHeight - scrollEl.clientHeight > MIN_SCROLLABLE_PX);
      syncActiveNode(scrollEl, nextNodes);

      // A click on a turn that was not on the page yet: go there once it is.
      const pending = pendingNavigationRef.current;
      const pendingNode = pending ? nextNodes[pending.nodeIndex] : null;
      if (!pending || !pendingNode) return;
      const top = minimapTargetTop(pendingNode.targetTurn, pending.target, scrollEl);
      if (top === null) return;
      pendingNavigationRef.current = null;
      lockActiveNode(pendingNode.index);
      scrollToTop(scrollEl, top, "smooth");
    }, MEASURE_THROTTLE_MS);
  }, [getStreamingMessage, lockActiveNode, messageRefs, scrollContainer, syncActiveNode]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    el.addEventListener("scroll", updateScroll, { passive: true });
    return () => el.removeEventListener("scroll", updateScroll);
  }, [scrollContainer, updateScroll]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    const syncLayout = () => {
      measureNodes();
      updateScroll();
    };
    const observer = new ResizeObserver(syncLayout);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    syncLayout();
    return () => {
      observer.disconnect();
      if (measureThrottleRef.current) {
        clearTimeout(measureThrottleRef.current);
        measureThrottleRef.current = null;
      }
    };
  }, [measureNodes, scrollContainer, updateScroll]);

  useEffect(() => {
    const timeout = setTimeout(() => {
      measureNodes();
      updateScroll();
    }, 50);
    return () => clearTimeout(timeout);
  }, [messages.length, turnAnchors, measureNodes, updateScroll]);

  /** Scrolls to a turn's prompt (`behavior` "auto" while dragging along the rail), an answer or a heading. */
  const navigate = useCallback((node: NodeInfo, target: MinimapTarget, behavior: ScrollBehavior = "smooth") => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    lockActiveNode(node.index);
    if (!isTargetRendered(node.targetTurn, target)) {
      pendingNavigationRef.current = { nodeIndex: node.index, target };
      onRevealHistory();
      return;
    }
    const top = minimapTargetTop(node.targetTurn, target, scrollEl);
    if (top !== null) scrollToTop(scrollEl, top, behavior);
  }, [lockActiveNode, onRevealHistory, scrollContainer]);

  /** The node at `ratio` down the rail, if the pointer is on or near one. */
  const nodeAt = useCallback((ratio: number) => (
    nearestNodeAt(layoutRef.current, containerRef.current?.clientHeight ?? 0, ratio)
  ), []);

  return { containerRef, visible, allNodes, layout, minimapHeight, activeIndex, navigate, nodeAt };
}
