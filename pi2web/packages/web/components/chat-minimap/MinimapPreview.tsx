// The minimap's preview beside the rail: every turn numbered, with its prompt
// and its answers' outlines, each a button that scrolls the chat there. The
// turn the pointer is at on the rail is marked and kept in the middle.
import { useEffect, useRef } from "react";
import { getUserPreview, type MinimapTarget, type NodeInfo } from "@/lib/transcript/chat-minimap";
import { isHiddenCustomMessage } from "@pi2web/shared/message-display";
import type { CustomMessage } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import styles from "../ChatMinimap.module.css";
import { AssistantOutline } from "./AssistantOutline";

export function MinimapPreview({ nodes, turnsBefore, locatedIndex, onPointerEnter, onNavigate, onShowEarlier }: {
  nodes: readonly NodeInfo[];
  /** Turns of the branch not loaded yet: numbers continue from them. */
  turnsBefore: number;
  /** The turn the pointer is at on the rail. */
  locatedIndex: number | null;
  onPointerEnter: () => void;
  onNavigate: (node: NodeInfo, target: MinimapTarget) => void;
  onShowEarlier: () => void;
}) {
  const { t } = useI18n();
  const boxRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<number, HTMLDivElement>());

  useEffect(() => {
    if (locatedIndex === null) return;
    const box = boxRef.current;
    const item = itemRefs.current.get(locatedIndex);
    if (!box || !item) return;
    box.scrollTop = Math.max(0, item.offsetTop - (box.clientHeight - item.offsetHeight) / 2);
  }, [nodes, locatedIndex]);

  return (
    <div
      ref={boxRef}
      className={styles.preview}
      data-minimap-preview-box=""
      onMouseEnter={onPointerEnter}
      onMouseDown={(event) => event.stopPropagation()}
      onMouseMove={(event) => event.stopPropagation()}
    >
      {turnsBefore > 0 && (
        <button
          type="button"
          className={styles.earlier}
          data-minimap-preview-earlier=""
          onClick={onShowEarlier}
        >
          {t("chatMinimap.earlierTurns", { count: turnsBefore })}
        </button>
      )}
      {nodes.map((node) => {
        const { toolCount, userMessage, assistantPreviews } = node.targetTurn;
        return (
          <div
            key={node.index}
            ref={(element) => {
              if (element) itemRefs.current.set(node.index, element);
              else itemRefs.current.delete(node.index);
            }}
            className={styles.turn}
            data-minimap-preview-index={node.index}
            data-located={locatedIndex === node.index ? "true" : undefined}
          >
            <span className={styles.number}>
              <span aria-hidden="true">
                {String(turnsBefore + node.index + 1).padStart(2, "0")}
              </span>
              {toolCount > 0 && (
                <span
                  className={styles.toolBadge}
                  role="img"
                  title={t("chatMinimap.toolCalls", { count: toolCount })}
                  aria-label={t("chatMinimap.toolCalls", { count: toolCount })}
                >
                  {toolCount > 99 ? "99+" : toolCount}
                </span>
              )}
            </span>
            <div className={styles.content}>
              <button
                type="button"
                className={styles.user}
                data-minimap-preview-user={node.index}
                onClick={() => onNavigate(node, { kind: "user" })}
              >
                <span className={styles.userText}>
                  {isHiddenCustomMessage(userMessage)
                    ? t("chatMinimap.extensionTurn", { type: (userMessage as CustomMessage).customType })
                    : getUserPreview(userMessage)}
                </span>
              </button>
              {assistantPreviews.map((assistant, assistantIndex) => (
                <div key={assistantIndex} className={styles.assistant}>
                  <button
                    type="button"
                    className={styles.assistantJump}
                    data-minimap-preview-assistant={`${node.index}-${assistantIndex}`}
                    onClick={() => onNavigate(node, { kind: "assistant", assistantIndex })}
                    aria-label={t("chatMinimap.locateAssistant")}
                    title={t("chatMinimap.locateAssistant")}
                  >
                    A
                  </button>
                  <AssistantOutline
                    markdown={assistant.markdown}
                    onAnswerClick={() => onNavigate(node, { kind: "assistant", assistantIndex })}
                    onHeadingClick={(headingIndex) => onNavigate(node, { kind: "heading", assistantIndex, headingIndex })}
                  />
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
