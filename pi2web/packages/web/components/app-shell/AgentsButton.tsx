import { useI18n } from "@/hooks/useI18n";
import type { ShellLayout } from "@/hooks/app-shell/useShellLayout";
import { TOP_BAR_ICON_BUTTON_SIZE } from "@/lib/layout/top-panel";

interface AgentsBadge {
  count: number;
  running: boolean;
}

export interface AgentsButtonState {
  hasFamily: boolean;
  label: string;
  badge: AgentsBadge | null;
}

// The Agents switcher's button. A narrow phone shows it left of the More button instead of
// folding it into that menu: the bar has the room, and the badge stays in sight.
export function AgentsButton({ mobile, layout, hasFamily, label, badge }: AgentsButtonState & { mobile: boolean; layout: ShellLayout }) {
  const { t: translate } = useI18n();
  const { activeTopPanel, agentsButtonRef, isNarrowMobile, toggleTopPanel } = layout;
  const open = activeTopPanel === "agents";
  return (
    <button
      ref={agentsButtonRef}
      type="button"
      // On a narrow phone it sits outside the More menu, so it leaves that menu as it is.
      onClick={() => toggleTopPanel("agents", mobile && !isNarrowMobile)}
      disabled={!hasFamily}
      title={label}
      aria-label={label}
      aria-pressed={open}
      style={{
        position: "relative",
        display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
        width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
        height: "100%", padding: mobile ? 0 : "0 12px",
        background: open ? "var(--bg-selected)" : "none",
        border: "none",
        borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
        borderRight: "1px solid var(--border)",
        color: open ? "var(--text)" : hasFamily ? "var(--text-muted)" : "var(--text-dim)",
        cursor: hasFamily ? "pointer" : "not-allowed", opacity: hasFamily ? 1 : 0.45,
        flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
        transition: "color 0.1s, background 0.1s",
      }}
      data-mobile-toolbar-action={mobile ? "agents" : undefined}
    >
      <svg width={mobile ? 16 : 13} height={mobile ? 16 : 13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
      </svg>
      {!mobile && <span>{translate("agentSwitcher.title")}</span>}
      {badge && badge.count > 0 && <AgentsCount badge={badge} mobile={mobile} />}
    </button>
  );
}

// While subagents run: their count, ringed by a spinner; otherwise all of them.
function AgentsCount({ badge, mobile }: { badge: AgentsBadge; mobile: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{
        position: "relative",
        minWidth: 15, height: 15, padding: "0 4px", display: "grid", placeItems: "center",
        borderRadius: 7,
        background: badge.running ? "color-mix(in srgb, var(--accent) 22%, var(--bg-panel))" : "var(--bg-selected)",
        color: "var(--accent)",
        fontSize: 10, lineHeight: 1, fontVariantNumeric: "tabular-nums",
        fontWeight: badge.running ? 600 : undefined,
        ...(mobile ? { position: "absolute", top: 3, right: 3, minWidth: 13, height: 13, padding: "0 3px", fontSize: 9 } : {}),
      }}
    >
      {badge.running && (
        <svg
          className="animate-spin motion-reduce:animate-none"
          viewBox="0 0 24 24" fill="none" aria-hidden="true"
          style={{ position: "absolute", top: -3, left: -3, width: "calc(100% + 6px)", height: "calc(100% + 6px)", pointerEvents: "none" }}
        >
          <circle cx="12" cy="12" r="11" stroke="currentColor" strokeWidth="2" opacity="0.2" />
          <path d="M23 12a11 11 0 0 0-11-11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      )}
      {badge.count}
    </span>
  );
}
