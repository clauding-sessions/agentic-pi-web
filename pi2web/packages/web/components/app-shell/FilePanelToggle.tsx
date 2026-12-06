import { useI18n } from "@/hooks/useI18n";
import type { ShellLayout } from "@/hooks/app-shell/useShellLayout";
import { TOP_BAR_ICON_BUTTON_SIZE } from "@/lib/layout/top-panel";

// Shows or hides the right panel. A narrow phone's open More menu covers it.
export function FilePanelToggle({ mobile, layout, showChat }: { mobile: boolean; layout: ShellLayout; showChat: boolean }) {
  const { t: translate } = useI18n();
  const { handleRightPanelToggle, isNarrowMobile, mobileToolbarMoreOpen, rightPanelOpen } = layout;
  const covered = mobile && isNarrowMobile && mobileToolbarMoreOpen;
  const label = rightPanelOpen ? translate("files.hidePanel") : translate("files.showPanel");
  return (
    <button
      type="button"
      onClick={handleRightPanelToggle}
      disabled={covered}
      tabIndex={covered ? -1 : undefined}
      aria-controls="file-panel"
      aria-expanded={rightPanelOpen}
      aria-hidden={covered ? true : undefined}
      title={label}
      aria-label={label}
      data-mobile-toolbar-file={mobile ? "true" : undefined}
      style={{
        // With a chat the Debug button is right-aligned instead (DebugButton).
        marginLeft: !mobile && !showChat ? "auto" : 0,
        display: "flex", alignItems: "center", justifyContent: "center",
        width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
        visibility: covered ? "hidden" : "visible",
        pointerEvents: covered ? "none" : "auto",
        background: rightPanelOpen ? "var(--bg-selected)" : "none",
        border: "none", borderLeft: "1px solid var(--border)",
        color: rightPanelOpen ? "var(--text)" : "var(--text-muted)",
        cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
      }}
      onMouseEnter={(event) => { if (!covered) event.currentTarget.style.color = "var(--text)"; }}
      onMouseLeave={(event) => { event.currentTarget.style.color = rightPanelOpen ? "var(--text)" : "var(--text-muted)"; }}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" />
      </svg>
    </button>
  );
}
