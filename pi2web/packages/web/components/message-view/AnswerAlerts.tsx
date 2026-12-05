import type { CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";

const ALERT_STYLE: CSSProperties = {
  padding: "7px 10px",
  borderRadius: 6,
  fontFamily: "var(--font-mono)",
  fontSize: 12,
  lineHeight: 1.5,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
};

/** The provider's error that ended an answer. */
export function ProviderErrorAlert({ message, spaced }: { message: string; spaced: boolean }) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="pw-alert pw-alert-error"
      style={{ ...ALERT_STYLE, marginTop: spaced ? 8 : 0, border: "1px solid rgba(239,68,68,0.3)", background: "rgba(239,68,68,0.07)", color: "var(--danger)" }}
    >
      {t("chat.providerError", { message })}
    </div>
  );
}

/**
 * An answer the output limit cut off. One cut off before it answered at all offers to compact the
 * context, which is what leaves the model room to answer.
 */
export function TruncationAlert({ unanswered, spaced, onCompact, isCompacting, compactError }: {
  unanswered: boolean;
  spaced: boolean;
  onCompact?: () => void;
  isCompacting?: boolean;
  compactError?: string | null;
}) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="pw-alert pw-alert-warning"
      style={{ ...ALERT_STYLE, marginTop: spaced ? 8 : 0, border: "1px solid rgba(234,179,8,0.3)", background: "rgba(234,179,8,0.07)", color: "#ca8a04" }}
    >
      {t(unanswered ? "chat.truncatedWithoutAnswer" : "chat.truncatedByOutputLimit")}
      {unanswered && onCompact && (
        <button
          type="button"
          onClick={onCompact}
          disabled={isCompacting}
          style={{
            display: "block",
            marginTop: 8,
            padding: "3px 8px",
            border: "1px solid currentColor",
            borderRadius: 5,
            background: "transparent",
            color: "inherit",
            cursor: isCompacting ? "default" : "pointer",
            font: "inherit",
          }}
        >
          {t(isCompacting ? "chat.compacting" : "chat.compactContext")}
        </button>
      )}
      {unanswered && compactError && (
        <div style={{ marginTop: 8, color: "var(--danger)", whiteSpace: "pre-wrap" }}>{compactError}</div>
      )}
    </div>
  );
}
