import { BranchNavigator } from "@/components/BranchNavigator";
import { AgentsButton, type AgentsButtonState } from "./AgentsButton";
import { useI18n } from "@/hooks/useI18n";
import type { useBranchNavigation } from "@/hooks/useBranchNavigation";
import type { ShellLayout } from "@/hooks/app-shell/useShellLayout";
import type { useSystemInfo } from "@/hooks/app-shell/useSystemInfo";
import { TOP_BAR_ICON_BUTTON_SIZE } from "@/lib/layout/top-panel";

interface Props {
  mobile: boolean;
  layout: ShellLayout;
  showChat: boolean;
  /** The chat shows a saved session: its full history can open. */
  hasSession: boolean;
  onViewFullHistory: () => void;
  agents: AgentsButtonState;
  branches: ReturnType<typeof useBranchNavigation>;
  systemInfo: ReturnType<typeof useSystemInfo>;
}

// The chat's actions in the top bar: its full history, its agents, its branches, its system
// prompt and its tools.
export function ChatToolbarActions({ mobile, layout, showChat, hasSession, onViewFullHistory, agents, branches, systemInfo }: Props) {
  const { t: translate } = useI18n();
  const { activeTopPanel, isNarrowMobile, setMobileToolbarMoreOpen, toggleTopPanel, topBarRef } = layout;
  const { systemPrompt, systemTools, handleSystemInfoToggle } = systemInfo;
  if (!mobile && !showChat) return null;
  return (
    <div style={{ display: "flex", alignItems: "stretch", height: "100%" }}>
      <button
        type="button"
        onClick={() => {
          onViewFullHistory();
          if (mobile && isNarrowMobile) setMobileToolbarMoreOpen(true);
        }}
        disabled={!hasSession}
        title={hasSession ? translate("history.full") : translate("history.unsaved")}
        aria-label={translate("history.full")}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
          height: "100%",
          padding: mobile ? 0 : "0 12px",
          background: "none",
          border: "none",
          borderTop: "2px solid transparent",
          borderRight: "1px solid var(--border)",
          color: hasSession ? "var(--text-muted)" : "var(--text-dim)",
          cursor: hasSession ? "pointer" : "not-allowed",
          opacity: hasSession ? 1 : 0.45,
          flexShrink: 0,
          fontSize: 11,
          whiteSpace: "nowrap",
          transition: "color 0.1s, background 0.1s, opacity 0.1s",
        }}
        onMouseEnter={(event) => {
          if (!hasSession) return;
          event.currentTarget.style.color = "var(--text)";
          event.currentTarget.style.background = "var(--bg-hover)";
        }}
        onMouseLeave={(event) => {
          event.currentTarget.style.color = hasSession ? "var(--text-muted)" : "var(--text-dim)";
          event.currentTarget.style.background = "none";
        }}
        data-mobile-toolbar-action={mobile ? "history" : undefined}
      >
        <svg
          width={mobile ? 16 : 12}
          height={mobile ? 16 : 12}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            color: hasSession ? "var(--text-muted)" : "var(--text-dim)",
            flexShrink: 0,
          }}
          aria-hidden="true"
        >
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
        {!mobile && <span>{translate("history.label")}</span>}
      </button>
      {/* A narrow phone shows it in the bar, beside the More button. */}
      {!(mobile && isNarrowMobile) && <AgentsButton mobile={mobile} layout={layout} {...agents} />}
      {branches.sessionHasBranches && (mobile ? (
        <button
          type="button"
          onClick={() => toggleTopPanel("branches", true)}
          title={translate("i18n.branches")}
          aria-label={translate("i18n.branches")}
          aria-pressed={activeTopPanel === "branches"}
          style={{
            display: "flex", alignItems: "center", justifyContent: "center",
            width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
            background: activeTopPanel === "branches" ? "var(--bg-selected)" : "none",
            border: "none",
            borderTop: activeTopPanel === "branches" ? "2px solid var(--accent)" : "2px solid transparent",
            borderRight: "1px solid var(--border)",
            color: activeTopPanel === "branches" ? "var(--text)" : "var(--text-muted)",
            cursor: "pointer", flexShrink: 0,
          }}
          data-mobile-toolbar-action="branches"
        >
          <svg width={mobile ? 16 : 12} height={mobile ? 16 : 12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: branches.branchTree.length > 0 ? "var(--accent)" : "var(--text-dim)" }} aria-hidden="true">
            <line x1="6" y1="3" x2="6" y2="15" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
            <path d="M18 9a9 9 0 0 1-9 9" />
          </svg>
        </button>
      ) : (
        <BranchNavigator
          tree={branches.branchTree}
          activeLeafId={branches.branchActiveLeafId}
          onLeafChange={branches.handleBranchLeafChange}
          locked={branches.branchSwitchLocked}
          inline
          containerRef={topBarRef}
          open={activeTopPanel === "branches"}
          onToggle={() => toggleTopPanel("branches")}
          hasSession
        />
      ))}
      <SystemInfoButton panel="system" mobile={mobile} layout={layout} showChat={showChat} onToggle={handleSystemInfoToggle} lit={Boolean(systemPrompt)} />
      <SystemInfoButton panel="tools" mobile={mobile} layout={layout} showChat={showChat} onToggle={handleSystemInfoToggle} lit={Boolean(systemTools?.some((tool) => tool.active))} />
    </div>
  );
}

const SYSTEM_INFO_LABELS = {
  system: { title: "system.prompt", label: "system.label" },
  tools: { title: "tools.title", label: "tools.label" },
} as const;

// The System and Tools buttons; the icon is lit once the chat reported a prompt, or an active tool.
function SystemInfoButton({ panel, mobile, layout, showChat, onToggle, lit }: {
  panel: "system" | "tools";
  mobile: boolean;
  layout: ShellLayout;
  showChat: boolean;
  onToggle: (panel: "system" | "tools", keepMobileToolbarOpen?: boolean) => void;
  lit: boolean;
}) {
  const { t: translate } = useI18n();
  const open = layout.activeTopPanel === panel;
  const unavailable = mobile && !showChat;
  const { title, label } = SYSTEM_INFO_LABELS[panel];
  return (
    <button
      type="button"
      onClick={() => onToggle(panel, mobile)}
      disabled={unavailable}
      title={translate(title)}
      aria-label={translate(title)}
      aria-pressed={open}
      style={{
        display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
        width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
        height: "100%", padding: mobile ? 0 : "0 12px",
        background: open ? "var(--bg-selected)" : "none",
        border: "none",
        borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
        borderRight: "1px solid var(--border)",
        cursor: unavailable ? "not-allowed" : "pointer",
        color: open ? "var(--text)" : "var(--text-muted)",
        opacity: unavailable ? 0.45 : 1,
        fontSize: 11, whiteSpace: "nowrap", transition: "color 0.1s, background 0.1s",
      }}
      onMouseEnter={(event) => {
        if (unavailable) return;
        event.currentTarget.style.color = "var(--text)";
      }}
      onMouseLeave={(event) => {
        event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)";
      }}
      data-mobile-toolbar-action={mobile ? panel : undefined}
    >
      <svg width={mobile ? 16 : 12} height={mobile ? 16 : 12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: lit ? "var(--accent)" : "var(--text-dim)", flexShrink: 0 }} aria-hidden="true">
        {panel === "system" ? (
          <>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="8" y1="13" x2="16" y2="13" />
            <line x1="8" y1="17" x2="13" y2="17" />
          </>
        ) : (
          <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z" />
        )}
      </svg>
      {!mobile && <span>{translate(label)}</span>}
    </button>
  );
}
