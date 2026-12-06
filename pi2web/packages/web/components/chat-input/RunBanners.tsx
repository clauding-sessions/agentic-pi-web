// What the running session reports above the composer: the queued steering and follow-up
// messages (delivered by pi on upcoming turns), a retry in progress, and how a compaction ended.
import { DismissButton } from "@/components/DismissButton";
import { useI18n } from "@/hooks/useI18n";
import type { CompactResultInfo, QueuedMessages } from "@/lib/agent-session/agent-session-types";
import { compactResultText } from "@/lib/chat-input/controls";

function QueuedMessageRow({ kind, text }: { kind: "steer" | "follow-up"; text: string }) {
  return (
    <div
      title={text}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "3px 10px",
        fontSize: 12,
        color: "var(--text-muted)",
        minWidth: 0,
      }}
    >
      <span
        style={{
          flexShrink: 0,
          fontSize: 10,
          fontFamily: "var(--font-mono)",
          padding: "1px 7px",
          borderRadius: 999,
          border: `1px solid ${kind === "steer" ? "color-mix(in srgb, var(--accent) 45%, transparent)" : "var(--border)"}`,
          color: kind === "steer" ? "var(--accent)" : "var(--text-dim)",
        }}
      >
        {kind}
      </span>
      <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text}</span>
    </div>
  );
}

export function QueuedMessagesBox({ queuedMessages, onRecallQueue }: { queuedMessages?: QueuedMessages | null; onRecallQueue?: () => void }) {
  const { t } = useI18n();
  const count = (queuedMessages?.steering.length ?? 0) + (queuedMessages?.followUp.length ?? 0);
  if (count === 0) return null;
  return (
    <div style={{
      display: "flex",
      flexDirection: "column",
      minHeight: 72, // the header and one whole row
      marginBottom: 8,
      border: "1px solid var(--border)",
      borderRadius: 6,
      background: "var(--bg-panel)",
      padding: "5px 0",
    }}>
      <div style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        padding: "2px 8px 4px 10px",
      }}>
        <span style={{
          fontSize: 10,
          fontFamily: "var(--font-mono)",
          color: "var(--text-dim)",
          textTransform: "uppercase",
          letterSpacing: 0.4,
        }}>
          {t("chat.queued", { count })}
        </span>
        {onRecallQueue && (
          <button
            onClick={onRecallQueue}
            title={t("chat.recallTitle")}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "4px 12px",
              fontSize: 12,
              color: "var(--text)",
              background: "transparent",
              border: "1px solid var(--border)",
              borderRadius: 7,
              cursor: "pointer",
              transition: "background 0.12s, border-color 0.12s",
              whiteSpace: "nowrap",
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = "var(--bg-hover)";
              e.currentTarget.style.borderColor = "color-mix(in srgb, var(--accent) 45%, var(--border))";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "transparent";
              e.currentTarget.style.borderColor = "var(--border)";
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 14 4 9 9 4" />
              <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
            </svg>
            {t("chat.recall")}
          </button>
        )}
      </div>
      {/* Only the rows scroll: a long queue must not push the input and its buttons off screen (#1428). */}
      <div style={{
        maxHeight: "min(180px, calc(var(--app-viewport-height, 100dvh) * 0.25))",
        overflowY: "auto",
        overscrollBehavior: "contain",
      }}>
        {queuedMessages?.steering.map((text, i) => (
          <QueuedMessageRow key={`steer-${i}`} kind="steer" text={text} />
        ))}
        {queuedMessages?.followUp.map((text, i) => (
          <QueuedMessageRow key={`followup-${i}`} kind="follow-up" text={text} />
        ))}
      </div>
    </div>
  );
}

export function RetryBanner({ retryInfo }: { retryInfo?: { attempt: number; maxAttempts: number; errorMessage?: string } | null }) {
  const { t } = useI18n();
  if (!retryInfo) return null;
  return (
    <div style={{
      marginBottom: 8, padding: "5px 10px",
      background: "rgba(234,179,8,0.08)", border: "1px solid rgba(234,179,8,0.25)",
      borderRadius: 6, fontSize: 12, color: "rgba(180,130,0,0.9)",
      display: "flex", alignItems: "center", gap: 6,
    }}>
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
      </svg>
      {t("chat.retrying", { attempt: retryInfo.attempt, max: retryInfo.maxAttempts })}{retryInfo.errorMessage && <span style={{ opacity: 0.7, marginLeft: 4 }}>— {retryInfo.errorMessage}</span>}
    </div>
  );
}

export function CompactResultBanner({ compactResult }: { compactResult?: CompactResultInfo | null }) {
  const { t } = useI18n();
  if (!compactResult) return null;
  return (
    <div style={{
      marginBottom: 8, padding: "5px 10px",
      background: "rgba(16,185,129,0.08)", border: "1px solid rgba(16,185,129,0.24)",
      borderRadius: 6, fontSize: 12, color: "rgba(5,150,105,0.95)",
      display: "flex", alignItems: "center", gap: 6,
    }}>
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
        <polyline points="20 6 9 17 4 12" />
      </svg>
      {compactResultText(compactResult, t)}
    </div>
  );
}

export function CompactErrorBanner({ compactError, onDismiss }: { compactError?: string | null; onDismiss?: () => void }) {
  const { t } = useI18n();
  if (!compactError) return null;
  return (
    <div
      role="alert"
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 6,
        marginBottom: 8,
        padding: onDismiss ? "3px 3px 3px 10px" : "7px 10px",
        background: "rgba(239,68,68,0.07)",
        border: "1px solid rgba(239,68,68,0.3)",
        borderRadius: 6,
        color: "var(--danger)",
        fontFamily: "var(--font-mono)",
        fontSize: 12,
        lineHeight: 1.5,
      }}
    >
      <span style={{ minWidth: 0, flex: 1, padding: onDismiss ? "4px 0" : 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{compactError}</span>
      {onDismiss && <DismissButton onClick={onDismiss} title={t("chat.dismissCompactError")} />}
    </div>
  );
}
