// The controls row's run buttons: Compact (Stop compaction while it runs), Stop while the agent
// runs, and the completion sound's switch.
import type { ComposerControls } from "@/hooks/chat-input/useComposerControls";
import { useI18n } from "@/hooks/useI18n";

export interface RunControlProps {
  onAbort: () => void;
  onCompact?: () => void;
  onAbortCompaction?: () => void;
  isCompacting?: boolean;
  soundEnabled?: boolean;
  onSoundToggle?: () => void;
}

interface Props {
  settings: RunControlProps;
  controls: ComposerControls;
  isStreaming: boolean;
  isMobile: boolean;
  controlSize: number;
}

export function RunControls({ settings, controls, isStreaming, isMobile, controlSize }: Props) {
  const { t } = useI18n();
  const { onAbort, onCompact, onAbortCompaction, isCompacting, soundEnabled, onSoundToggle } = settings;
  const { controlsMenuOpen, isStrayClick } = controls;
  return (
    <>
      {(!isStreaming || isCompacting) && onCompact && (
        <div>
          <button
            onClick={isCompacting ? onAbortCompaction : (e) => { if (!isStrayClick(e)) onCompact(); }}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
              padding: isMobile ? "0 10px" : "8px 12px",
              width: isMobile ? "auto" : undefined,
              height: controlSize,
              background: isCompacting ? "rgba(239,68,68,0.08)" : "none",
              border: "none",
              borderRadius: 9,
              color: isCompacting ? "var(--danger)" : "var(--text-muted)",
              cursor: "pointer",
              fontSize: 12,
              transition: "background 0.12s, color 0.12s",
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = isCompacting ? "rgba(239,68,68,0.16)" : "var(--bg-hover)";
              e.currentTarget.style.color = isCompacting ? "var(--danger)" : "var(--text)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = isCompacting ? "rgba(239,68,68,0.08)" : "none";
              e.currentTarget.style.color = isCompacting ? "var(--danger)" : "var(--text-muted)";
            }}
            title={isCompacting ? t("chat.stopCompaction") : t("chat.compactContext")}
            aria-label={isCompacting ? t("chat.stopCompaction") : t("chat.compactContext")}
          >
            {isCompacting ? (
              <><svg width="10" height="10" viewBox="0 0 10 10" fill="none"><rect x="2" y="2" width="6" height="6" rx="1" fill="currentColor" /></svg>{(!isMobile || controlsMenuOpen) && <span style={{ whiteSpace: "nowrap" }}>{t("chat.compacting")}</span>}</>
            ) : (
              <><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="4 14 10 14 10 20" /><polyline points="20 10 14 10 14 4" />
                <line x1="10" y1="14" x2="3" y2="21" /><line x1="21" y1="3" x2="14" y2="10" />
              </svg>{(!isMobile || controlsMenuOpen) && <span style={{ whiteSpace: "nowrap" }}>{t("chat.compact")}</span>}</>
            )}
          </button>
        </div>
      )}

      {isStreaming && (
        <button
          onClick={onAbort}
          title={t("chat.stopAgent")}
          style={{
            display: "flex", alignItems: "center", gap: 6,
            padding: "8px 14px",
            height: controlSize,
            background: "rgba(239,68,68,0.08)",
            border: "1px solid rgba(239,68,68,0.3)",
            borderRadius: 9,
            color: "var(--danger)",
            cursor: "pointer",
            fontSize: 12, fontWeight: 600,
            whiteSpace: "nowrap", letterSpacing: "-0.01em",
            transition: "background 0.12s",
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(239,68,68,0.16)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(239,68,68,0.08)"; }}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <rect x="1.5" y="1.5" width="7" height="7" rx="1.5" fill="currentColor" />
          </svg>
          {t("chat.stop")}
        </button>
      )}

      {onSoundToggle !== undefined && (
        <button
          onClick={onSoundToggle}
          title={soundEnabled ? t("chat.disableSound") : t("chat.enableSound")}
          aria-label={soundEnabled ? t("chat.disableSound") : t("chat.enableSound")}
          style={{
            display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
            width: controlSize,
            height: controlSize,
            padding: 0,
            background: "none",
            border: "none",
            borderRadius: 9,
            color: soundEnabled ? "var(--text-muted)" : "var(--text-dim)",
            cursor: "pointer",
            opacity: soundEnabled ? 1 : 0.55,
            transition: "background 0.12s, color 0.12s, opacity 0.12s",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = "var(--bg-hover)";
            e.currentTarget.style.color = "var(--text)";
            e.currentTarget.style.opacity = "1";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = "none";
            e.currentTarget.style.color = soundEnabled ? "var(--text-muted)" : "var(--text-dim)";
            e.currentTarget.style.opacity = soundEnabled ? "1" : "0.55";
          }}
        >
          {soundEnabled ? (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
            </svg>
          ) : (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <line x1="23" y1="9" x2="17" y2="15" />
              <line x1="17" y1="9" x2="23" y2="15" />
            </svg>
          )}
        </button>
      )}
    </>
  );
}
