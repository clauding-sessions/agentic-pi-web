// The chat minimap: a rail beside the chat with a node per turn, the one being
// read marked. Pressing or dragging on the rail scrolls to the turn there;
// hovering opens the preview (components/chat-minimap/MinimapPreview.tsx)
// unless its lock keeps it closed.
import { memo, useCallback, useRef, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { MINIMAP_PADDING } from "@/lib/transcript/chat-minimap";
import type { AgentMessage } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import { useMinimapNodes } from "@/hooks/useMinimapNodes";
import { useMinimapPreview } from "@/hooks/useMinimapPreview";
import styles from "./ChatMinimap.module.css";
import { LockToggle } from "./LockToggle";
import { MinimapPreview } from "./chat-minimap/MinimapPreview";

interface Props {
  messages: AgentMessage[];
  /** The reply being streamed, read when the turns are measured: it never re-renders the minimap. */
  getStreamingMessage: () => Partial<AgentMessage> | null;
  scrollContainer: RefObject<HTMLDivElement | null>;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  onRevealHistory: () => void;
  /** Turns of the branch the server has not sent yet: numbers continue from it (#791). */
  turnsBefore: number;
  /** ChatWindow's getTurnAnchors() over `messages`: the minimap groups and reads refs as it renders. */
  turnAnchors: readonly boolean[];
}

const MINIMAP_WIDTH = 36;

const clampRatio = (clientY: number, rect: DOMRect) => Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));

export const ChatMinimap = memo(function ChatMinimap({
  messages,
  getStreamingMessage,
  scrollContainer,
  messageRefs,
  onRevealHistory,
  turnsBefore,
  turnAnchors,
}: Props) {
  const { t } = useI18n();
  const { containerRef, visible, allNodes, layout, minimapHeight, activeIndex, navigate, nodeAt } = useMinimapNodes({
    messages, getStreamingMessage, scrollContainer, messageRefs, turnAnchors, onRevealHistory,
  });
  const preview = useMinimapPreview();
  const { show: showPreview, setPointerRatio } = preview;
  const draggingRef = useRef(false);

  const handleMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!visible) return;
    draggingRef.current = true;
    showPreview();
    const rect = event.currentTarget.getBoundingClientRect();
    setPointerRatio(clampRatio(event.clientY, rect));
    const jumpToPointer = (clientY: number, behavior: ScrollBehavior) => {
      const node = nodeAt(clampRatio(clientY, rect));
      if (node) navigate(node, { kind: "user" }, behavior);
    };
    jumpToPointer(event.clientY, "smooth");
    const onMove = (moveEvent: MouseEvent) => {
      if (draggingRef.current) jumpToPointer(moveEvent.clientY, "auto");
    };
    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [navigate, nodeAt, setPointerRatio, showPreview, visible]);

  if (!visible) return null;

  const nearestNode = preview.pointerRatio === null ? null : nodeAt(preview.pointerRatio);
  const { nodes: positionedNodes, gap: nodeGap } = layout;
  const lastNodeTop = positionedNodes.length > 0
    ? positionedNodes[positionedNodes.length - 1].topRatio * minimapHeight
    : MINIMAP_PADDING;
  const railHeight = Math.max(1, lastNodeTop - MINIMAP_PADDING);

  return (
    <div
      ref={containerRef}
      onMouseDown={handleMouseDown}
      onMouseEnter={showPreview}
      onMouseLeave={preview.scheduleHide}
      onMouseMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        setPointerRatio((event.clientY - rect.top) / rect.height);
      }}
      style={{
        width: MINIMAP_WIDTH,
        flexShrink: 0,
        position: "relative",
        cursor: "pointer",
        userSelect: "none",
        borderLeft: "1px solid var(--border)",
        background: "var(--bg-panel)",
        overflow: "visible",
      }}
    >
      {turnsBefore > 0 && (
        <div
          data-minimap-earlier=""
          style={{
            position: "absolute",
            left: "50%",
            top: 0,
            height: MINIMAP_PADDING,
            width: 1,
            background: "repeating-linear-gradient(to bottom, var(--text-dim) 0 2px, transparent 2px 4px)",
            transform: "translateX(-50%)",
            zIndex: 0,
          }}
        />
      )}
      <div
        style={{
          position: "absolute",
          left: "50%",
          top: MINIMAP_PADDING,
          height: railHeight,
          width: 1,
          background: "var(--border)",
          transform: "translateX(-50%)",
          zIndex: 0,
        }}
      />

      {positionedNodes.map((node) => {
        const isNearest = preview.shown && nearestNode?.index === node.index;
        const isActive = activeIndex === node.index;
        return (
          <div
            key={node.index}
            data-minimap-node-index={node.index}
            data-minimap-node-active={isActive ? "" : undefined}
            style={{
              position: "absolute",
              top: `${node.topRatio * 100}%`,
              transform: "translateY(-50%)",
              left: 0,
              right: 0,
              height: Math.max(1, nodeGap),
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "none",
              zIndex: 2,
            }}
          >
            <div
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: isActive ? "rgba(128,128,128,0.42)" : "rgba(128,128,128,0.16)",
                border: `1.5px solid ${isActive ? "rgba(128,128,128,0.95)" : "rgba(128,128,128,0.58)"}`,
                boxShadow: isActive ? "0 0 0 2px var(--bg-panel)" : "none",
                transition: "transform 0.1s, background 0.1s",
                transform: isNearest ? "scale(1.25)" : "scale(1)",
              }}
            />
          </div>
        );
      })}

      <LockToggle
        locked={preview.locked}
        className={styles.lock}
        data-minimap-lock={preview.locked ? "on" : "off"}
        title={t(preview.locked ? "chatMinimap.unlockPreview" : "chatMinimap.lockPreview")}
        aria-label={t("chatMinimap.lockPreview")}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          preview.toggleLock();
        }}
      />

      {preview.shown && allNodes.length > 0 && (
        <MinimapPreview
          nodes={allNodes}
          turnsBefore={turnsBefore}
          locatedIndex={nearestNode?.index ?? null}
          onPointerEnter={showPreview}
          onNavigate={navigate}
          // The chat's top sentinel pages the older history in.
          onShowEarlier={() => scrollContainer.current?.scrollTo({ top: 0, behavior: "smooth" })}
        />
      )}
    </div>
  );
});
