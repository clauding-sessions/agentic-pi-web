// The composer's box: the draft's textarea, and beside or under it Send, or while a run streams
// the side-chat, Steer and Follow-up buttons.
import type { RefObject } from "react";
import type { ComposerDraft } from "@/hooks/chat-input/useComposerDraft";
import type { ComposerInputHandlers } from "@/hooks/chat-input/useComposerInput";
import type { ComposerSubmit, ComposerSubmitProps } from "@/hooks/chat-input/useComposerSubmit";
import { useI18n } from "@/hooks/useI18n";

interface Props {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  input: ComposerInputHandlers;
  draft: ComposerDraft;
  submit: ComposerSubmit;
  /** Quote mode: a short excerpt in a borderless box, labelled for the side chat it asks in. */
  compact: boolean;
  /** The draft above its buttons instead of beside them (lib/chat-input/composer.ts). */
  stacked: boolean;
  bashMode: boolean;
  isStreaming: boolean;
  isCompacting?: boolean;
  isMobile: boolean;
  onSideChat?: ComposerSubmitProps["onSideChat"];
  onSteer?: ComposerSubmitProps["onSteer"];
  onFollowUp?: ComposerSubmitProps["onFollowUp"];
}

export function ComposerRow({ textareaRef, input, draft, submit, compact, stacked, bashMode, isStreaming, isCompacting, isMobile, onSideChat, onSteer, onFollowUp }: Props) {
  const { t } = useI18n();
  const { value, attachedImages, attachedReferences } = draft;
  const canQueueStreamingMessage = Boolean(value.trim()) || attachedImages.length > 0 || attachedReferences.length > 0;
  return (
    <div
      className={stacked ? undefined : "chat-composer-row"}
      style={{
        minWidth: 0,
        display: "flex",
        flexDirection: stacked ? "column" : "row",
        gap: 8,
        alignItems: stacked ? "stretch" : "center",
        background: "var(--bg)",
        border: compact ? "none" : `1px solid ${bashMode ? "var(--tool-bg)" : isStreaming && (onSteer || onFollowUp)
          ? "rgba(234,179,8,0.4)"
          : "color-mix(in srgb, var(--border) 70%, transparent)"}`,
        borderRadius: compact ? 0 : 14,
        padding: compact ? 0 : isMobile ? "6px 6px 6px 12px" : "10px 10px 10px 14px",
        boxShadow: compact ? "none" : "0 1px 2px rgba(15,23,42,0.04), 0 8px 24px -12px rgba(15,23,42,0.10)",
        transition: "border-color 0.15s, background 0.15s, box-shadow 0.15s",
      }}
    >
      <textarea
        ref={textareaRef}
        className="chat-input-textarea"
        aria-label={compact ? t("chat.askInSideChat") : undefined}
        value={value}
        {...input}
        placeholder={
          isCompacting
            ? t("chat.compactingPlaceholder")
            : isStreaming && (onSteer || onFollowUp)
            ? t("chat.steerPlaceholder")
            : isStreaming ? t("chat.agentPlaceholder")
            : t("chat.messagePlaceholder")
        }
        rows={1}
        style={{
          flex: stacked ? "none" : 1,
          minWidth: 0,
          width: "100%",
          background: "none",
          border: "none",
          outline: "none",
          resize: "none",
          color: "var(--text)",
          fontSize: "var(--chat-content-font-size, 14px)",
          lineHeight: 1.6,
          fontFamily: "inherit",
          minHeight: compact ? 96 : 24,
          maxHeight: 200,
          overflow: "auto",
        }}
      />

      {isStreaming && !bashMode ? (
        <div style={{ display: "flex", alignItems: "stretch", gap: 6, flexShrink: 0, alignSelf: "flex-end" }}>
          {onSideChat && (
            <button
              type="button"
              onClick={submit.sendToSideChat}
              disabled={!value.trim() || attachedImages.length > 0}
              title={t("chat.sideChatHint")}
              aria-label={t("chat.sideChat")}
              className={`bg-transparent ${value.trim() && !attachedImages.length ? "cursor-pointer text-text-muted hover:bg-bg-hover hover:text-text" : "cursor-not-allowed text-text-dim"}`}
              style={{
                width: 38,
                display: "grid", placeItems: "center",
                padding: 0,
                border: "1px solid var(--border)",
                borderRadius: 8,
                transition: "background 0.12s",
              }}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12a8 8 0 0 1-8 8H5.5a2 2 0 0 1-1.4-3.4A8 8 0 1 1 21 12z" /><path d="M13 8.5v7M9.5 12h7" />
              </svg>
            </button>
          )}
          {onSteer && (
            <button
              onClick={() => submit.sendQueued("steer")}
              disabled={!canQueueStreamingMessage}
              title={t("chat.steerHint")}
              aria-label={t("chat.steer")}
              style={{
                display: "flex", alignItems: "center", gap: 5,
                padding: "7px 12px",
                background: canQueueStreamingMessage ? "rgba(234,179,8,0.12)" : "none",
                border: "1px solid rgba(234,179,8,0.35)",
                borderRadius: 8,
                color: canQueueStreamingMessage ? "rgba(180,130,0,1)" : "var(--text-dim)",
                cursor: canQueueStreamingMessage ? "pointer" : "not-allowed",
                fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em",
                transition: "background 0.12s",
              }}
            >
              <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 1 L9 5 L5 9" /><line x1="1" y1="5" x2="9" y2="5" />
              </svg>
              <span className="chat-composer-run-label">{t("chat.steer")}</span>
            </button>
          )}
          {onFollowUp && (
            <button
              onClick={() => submit.sendQueued("followup")}
              disabled={!canQueueStreamingMessage}
              title={`${t("chat.followUpHint")} (${isMobile ? "Ctrl/Cmd+" : ""}Alt/Option+Enter)`}
              aria-label={t("chat.followUp")}
              aria-keyshortcuts={isMobile ? "Control+Alt+Enter Meta+Alt+Enter" : "Alt+Enter"}
              style={{
                display: "flex", alignItems: "center", gap: 5,
                padding: "7px 12px",
                background: canQueueStreamingMessage ? "rgba(129,140,248,0.12)" : "none",
                border: "1px solid rgba(129,140,248,0.35)",
                borderRadius: 8,
                color: canQueueStreamingMessage ? "rgba(99,102,241,1)" : "var(--text-dim)",
                cursor: canQueueStreamingMessage ? "pointer" : "not-allowed",
                fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em",
                transition: "background 0.12s",
              }}
            >
              <svg width="12" height="12" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <line x1="5" y1="1" x2="5" y2="6" /><polyline points="2.5 3.5 5 1 7.5 3.5" />
                <line x1="2" y1="9" x2="8" y2="9" />
              </svg>
              <span className="chat-composer-run-label">{t("chat.followUp")}</span>
            </button>
          )}
        </div>
      ) : (
        <button
          className="pw-send"
          onClick={submit.handleSend}
          disabled={!value.trim() && !attachedImages.length}
          title={t("chat.send")}
          aria-label={t("chat.send")}
          style={{
            flexShrink: 0,
            alignSelf: "flex-end",
            display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
            // Mobile: icon-only so the placeholder and draft keep the width.
            ...(isMobile ? { width: 36, height: 36, padding: 0 } : { padding: "7px 14px" }),
            background: (value.trim() || attachedImages.length) ? "var(--accent)" : "var(--bg-panel)",
            border: "none",
            borderRadius: 8,
            color: (value.trim() || attachedImages.length) ? "var(--accent-contrast)" : "var(--text-dim)",
            cursor: (value.trim() || attachedImages.length) ? "pointer" : "not-allowed",
            fontSize: 13,
            fontWeight: 600,
            letterSpacing: "-0.01em",
            boxShadow: (value.trim() || attachedImages.length) ? "0 1px 3px color-mix(in srgb, var(--accent) 25%, transparent)" : "none",
            transition: "background 0.15s, box-shadow 0.15s",
          }}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="2" y1="7" x2="11" y2="7" />
            <polyline points="7.5 3 12 7 7.5 11" />
          </svg>
          {!isMobile && t("chat.send")}
        </button>
      )}
    </div>
  );
}
