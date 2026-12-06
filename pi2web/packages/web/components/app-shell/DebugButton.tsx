import { useI18n } from "@/hooks/useI18n";
import type { ShellLayout } from "@/hooks/app-shell/useShellLayout";
import { TOP_BAR_ICON_BUTTON_SIZE } from "@/lib/layout/top-panel";

// Icon only, right of the chat's actions; on a desktop it takes the bar's free space, so it
// sits left of the session stats. It only opens or closes its panel: nothing is loaded here.
export function DebugButton({ mobile, layout, showChat }: { mobile: boolean; layout: ShellLayout; showChat: boolean }) {
  const { t: translate } = useI18n();
  const { activeTopPanel, debugButtonRef, toggleTopPanel } = layout;
  if (!showChat) return null;
  const open = activeTopPanel === "debug";
  return (
    <button
      ref={debugButtonRef}
      type="button"
      onClick={() => toggleTopPanel("debug", mobile)}
      title={translate("debug.title")}
      aria-label={translate("debug.title")}
      aria-pressed={open}
      style={{
        marginLeft: mobile ? 0 : "auto",
        display: "flex", alignItems: "center", justifyContent: "center",
        width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
        background: open ? "var(--bg-selected)" : "none",
        border: "none",
        borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
        ...(mobile ? { borderRight: "1px solid var(--border)" } : { borderLeft: "1px solid var(--border)" }),
        color: open ? "var(--text)" : "var(--text-muted)",
        cursor: "pointer", flexShrink: 0, transition: "color 0.1s, background 0.1s",
      }}
      onMouseEnter={(event) => {
        event.currentTarget.style.color = "var(--text)";
      }}
      onMouseLeave={(event) => {
        event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)";
      }}
      data-mobile-toolbar-action={mobile ? "debug" : undefined}
    >
      <svg width={mobile ? 16 : 13} height={mobile ? 16 : 13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: open ? "var(--accent)" : "var(--text-dim)", flexShrink: 0 }} aria-hidden="true">
        <path d="M8 2l1.9 1.9M16 2l-1.9 1.9M9 7.1v-1a3 3 0 0 1 6 0v1" />
        <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6zM12 20v-9" />
        <path d="M6.5 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M21 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4" />
      </svg>
    </button>
  );
}
