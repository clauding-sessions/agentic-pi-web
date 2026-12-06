// The session's earlier inputs, above the composer: ↑ in an empty composer opens it.
import type { InputHistory } from "@/hooks/chat-input/useInputHistory";
import { useI18n } from "@/hooks/useI18n";

export function HistoryMenu({ history, inputHistory }: { history: InputHistory; inputHistory: string[] }) {
  const { t } = useI18n();
  return (
    <div
      ref={history.menuRef}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: "calc(100% + 8px)",
        zIndex: 120,
        background: "var(--bg)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        boxShadow: "0 -6px 20px rgba(0,0,0,0.12)",
        overflow: "hidden",
        maxHeight: "min(44vh, 360px)",
      }}
    >
      <div
        title={t("chat.inputHistory")}
        style={{
          height: 30,
          padding: "0 10px",
          borderBottom: "1px solid var(--border)",
          display: "flex",
          alignItems: "center",
          color: "var(--text-dim)",
        }}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 12a9 9 0 1 0 3-6.7" />
          <path d="M3 4v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
      </div>
      <div style={{ maxHeight: "calc(min(44vh, 360px) - 31px)", overflowY: "auto", padding: 4 }}>
        {inputHistory.map((item, index) => {
          const active = index === history.activeIndex;
          return (
            <button
              key={`${index}:${item}`}
              ref={(node) => {
                history.itemRefs.current[index] = node;
              }}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                history.apply(item);
              }}
              onMouseEnter={() => history.setActiveIndex(index)}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "7px 8px",
                border: "none",
                borderRadius: 6,
                background: active ? "var(--bg-selected)" : "none",
                color: "var(--text)",
                cursor: "pointer",
                textAlign: "left",
                fontSize: 12.5,
                lineHeight: 1.45,
              }}
            >
              <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)", paddingTop: 1 }}>
                {index + 1}
              </span>
              <span style={{ minWidth: 0, display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 2, overflow: "hidden", overflowWrap: "anywhere" }}>
                {item}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
