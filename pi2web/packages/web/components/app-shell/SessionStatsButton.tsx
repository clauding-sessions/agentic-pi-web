import type { ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { ShellLayout } from "@/hooks/app-shell/useShellLayout";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { formatCompactCount } from "@/lib/sessions/session-stats-format";
import { statsButtonSummary } from "@/lib/sessions/session-info";

const ARROW_UP = <><line x1="5" y1="8.5" x2="5" y2="1.5" /><polyline points="2 4 5 1.5 8 4" /></>;
const ARROW_DOWN = <><line x1="5" y1="1.5" x2="5" y2="8.5" /><polyline points="2 6 5 8.5 8 6" /></>;
const CACHE = <><path d="M8.5 5a3.5 3.5 0 1 1-1-2.45" /><polyline points="6.5 1.5 8.5 2.5 7.5 4.5" /></>;
const CONTEXT = <><path d="M1 9 L1 5 Q1 1 5 1 Q9 1 9 5 L9 9" /><line x1="1" y1="9" x2="9" y2="9" /></>;

function StatIcon({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

// Tokens, cost and context fill of the shown chat; opens the session panel. A phone shows fewer
// values as the button narrows (app/app-shell.css).
export function SessionStatsButton({ mobile, layout, showChat, sessionStats, contextUsage }: {
  mobile: boolean;
  layout: ShellLayout;
  showChat: boolean;
  sessionStats: SessionStatsInfo | null;
  contextUsage: ContextUsage | null;
}) {
  const { locale, t: translate } = useI18n();
  const { activeTopPanel, isNarrowMobile, mobileToolbarMoreOpen, toggleTopPanel } = layout;
  if (!mobile && (!showChat || (!sessionStats && !contextUsage))) return null;

  const tokens = sessionStats?.tokens;
  const { costText, contextColor, desktopContextText, mobileContextText, tooltip, hasMobileValues } = statsButtonSummary(sessionStats, contextUsage, translate, locale);
  const covered = mobile && isNarrowMobile && mobileToolbarMoreOpen;
  const open = activeTopPanel === "session";

  return (
    <button
      type="button"
      onClick={() => toggleTopPanel("session")}
      disabled={!showChat || covered}
      tabIndex={covered ? -1 : undefined}
      title={tooltip || translate("session.title")}
      aria-label={translate("session.title")}
      aria-pressed={open}
      aria-hidden={covered ? true : undefined}
      className={mobile ? "mobile-session-stats pw-stats" : "pw-stats"}
      data-mobile-toolbar-stats={mobile ? "true" : undefined}
      style={{
        // The Debug button before it takes the free space (DebugButton).
        marginLeft: 0,
        display: "flex", alignItems: "center", justifyContent: "flex-end",
        flex: mobile ? 1 : undefined,
        minWidth: 0,
        gap: mobile ? 7 : 10,
        paddingLeft: mobile ? 6 : 12,
        paddingRight: mobile ? 6 : 12,
        height: "100%",
        overflow: "hidden",
        visibility: covered ? "hidden" : "visible",
        pointerEvents: covered ? "none" : "auto",
        background: open ? "var(--bg-selected)" : "none",
        border: "none",
        borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
        fontSize: 11, color: "var(--text-muted)",
        whiteSpace: "nowrap", cursor: showChat ? "pointer" : "default",
        fontVariantNumeric: "tabular-nums",
        transition: "color 0.1s, background 0.1s",
      }}
      onMouseEnter={(event) => {
        if (showChat && !covered) event.currentTarget.style.color = "var(--text)";
      }}
      onMouseLeave={(event) => {
        event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)";
      }}
    >
      {mobile ? (
        <>
          {tokens && tokens.input > 0 && (
            <span className="mobile-session-stat-io" style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
              <StatIcon size={10}>{ARROW_UP}</StatIcon>
              {formatCompactCount(tokens.input)}
            </span>
          )}
          {tokens && tokens.output > 0 && (
            <span className="mobile-session-stat-io" style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
              <StatIcon size={10}>{ARROW_DOWN}</StatIcon>
              {formatCompactCount(tokens.output)}
            </span>
          )}
          {costText && (
            <span className="mobile-session-stat-cost" style={{ color: "var(--text)", fontWeight: 500, flexShrink: 0 }}>
              {costText}
            </span>
          )}
          {mobileContextText && (
            <span style={{ color: contextColor, flexShrink: 0 }}>
              {mobileContextText}
            </span>
          )}
          {!hasMobileValues && showChat && (
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", color: "var(--text-dim)" }}>
              {translate("session.title")}
            </span>
          )}
        </>
      ) : (
        <>
          {tokens && tokens.input > 0 && (
            <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <StatIcon size={12}>{ARROW_UP}</StatIcon>
              {formatCompactCount(tokens.input)}
            </span>
          )}
          {tokens && tokens.output > 0 && (
            <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <StatIcon size={12}>{ARROW_DOWN}</StatIcon>
              {formatCompactCount(tokens.output)}
            </span>
          )}
          {tokens && tokens.cacheRead > 0 && (
            <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <StatIcon size={12}>{CACHE}</StatIcon>
              {formatCompactCount(tokens.cacheRead)}
            </span>
          )}
          {costText && (
            <span style={{ display: "flex", alignItems: "center", color: "var(--text)", fontWeight: 500 }}>
              {costText}
            </span>
          )}
          {desktopContextText && (
            <span style={{ display: "flex", alignItems: "center", gap: 4, color: contextColor }}>
              <StatIcon size={12}>{CONTEXT}</StatIcon>
              {desktopContextText}
            </span>
          )}
        </>
      )}
    </button>
  );
}
