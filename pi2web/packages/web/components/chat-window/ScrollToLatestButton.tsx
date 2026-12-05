// The arrow over the composer that scrolls the transcript back to its newest message.
import { useI18n } from "@/hooks/useI18n";

export function ScrollToLatestButton({ visible, right, onClick }: { visible: boolean; right: number; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <div
      style={{
        position: "absolute",
        bottom: "100%",
        left: 0,
        right,
        display: "flex",
        justifyContent: "center",
        paddingBottom: 10,
        pointerEvents: "none",
        zIndex: 20,
      }}
    >
      <button
        type="button"
        className={`chat-scroll-to-bottom${visible ? " is-visible" : ""}`}
        title={t("chat.scrollToLatest")}
        aria-label={t("chat.scrollToLatest")}
        onClick={onClick}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 5v14M5 12l7 7 7-7" />
        </svg>
      </button>
    </div>
  );
}
