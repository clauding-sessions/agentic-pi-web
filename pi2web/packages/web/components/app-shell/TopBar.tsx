import type { ReactNode } from "react";
import { BranchNavigator } from "@/components/BranchNavigator";
import { AgentsButton, type AgentsButtonState } from "./AgentsButton";
import { ChatToolbarActions } from "./ChatToolbarActions";
import { DebugButton } from "./DebugButton";
import { FilePanelToggle } from "./FilePanelToggle";
import { ProjectTrustWarning } from "./ProjectTrustWarning";
import { SessionStatsButton } from "./SessionStatsButton";
import { useI18n } from "@/hooks/useI18n";
import type { useBranchNavigation } from "@/hooks/useBranchNavigation";
import type { ShellLayout } from "@/hooks/app-shell/useShellLayout";
import type { useSystemInfo } from "@/hooks/app-shell/useSystemInfo";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { TOP_BAR_ICON_BUTTON_SIZE } from "@/lib/layout/top-panel";

interface Props {
  layout: ShellLayout;
  showChat: boolean;
  hasSession: boolean;
  onViewFullHistory: () => void;
  agents: AgentsButtonState;
  branches: ReturnType<typeof useBranchNavigation>;
  systemInfo: ReturnType<typeof useSystemInfo>;
  sessionStats: SessionStatsInfo | null;
  contextUsage: ContextUsage | null;
  /** The project's resources wait for the user's trust: the bar warns, and opens the dialog. */
  untrustedProject: boolean;
  onOpenTrustDialog: () => void;
  /** Under the row: the dropdown and the Agents strip. */
  children: ReactNode;
}

// The bar above the chat. A phone shows icons only; a narrow phone folds the chat's actions into
// the More menu, which covers the bar right of the Agents and More buttons.
export function TopBar({
  layout,
  showChat,
  hasSession,
  onViewFullHistory,
  agents,
  branches,
  systemInfo,
  sessionStats,
  contextUsage,
  untrustedProject,
  onOpenTrustDialog,
  children,
}: Props) {
  const { t: translate } = useI18n();
  const { activeTopPanel, handleMobileToolbarMoreToggle, handleSidebarToggle, isMobile, isNarrowMobile, mobileToolbarMoreOpen, mobileToolbarRef, sidebarOpen, toggleTopPanel, topBarRef } = layout;
  const showTrustWarning = showChat && untrustedProject;
  const moreControlsLabel = mobileToolbarMoreOpen ? translate("chat.close") : translate("chat.moreControls");
  const toolbarActions = (mobile: boolean) => (
    <ChatToolbarActions mobile={mobile} layout={layout} showChat={showChat} hasSession={hasSession} onViewFullHistory={onViewFullHistory} agents={agents} branches={branches} systemInfo={systemInfo} />
  );
  const statsButton = (mobile: boolean) => (
    <SessionStatsButton mobile={mobile} layout={layout} showChat={showChat} sessionStats={sessionStats} contextUsage={contextUsage} />
  );
  return (
    <div ref={topBarRef} className="pw-topbar" style={{ flexShrink: 0, background: "var(--bg-panel)" }}>
      <div className="pw-topbar-row" style={{ display: "flex", alignItems: "center", position: "relative", borderBottom: "1px solid var(--border)", height: "calc(var(--top-bar-height) + env(safe-area-inset-top))", paddingTop: "env(safe-area-inset-top)" }}>
        <button
          onClick={handleSidebarToggle}
          title={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
          aria-label={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
          style={{
            display: "flex", alignItems: "center", justifyContent: "center",
            width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
            background: "none", border: "none", borderRight: "1px solid var(--border)",
            color: "var(--text-muted)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s",
          }}
          onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; }}
        >
          {sidebarOpen ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          ) : (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          )}
        </button>
        {isMobile && (
          <div
            ref={mobileToolbarRef}
            data-mobile-toolbar="true"
            style={{
              position: "relative",
              display: "flex",
              alignItems: "stretch",
              flex: 1,
              minWidth: 0,
              height: "100%",
            }}
          >
            {isNarrowMobile && <AgentsButton mobile layout={layout} {...agents} />}
            {isNarrowMobile && (
              <button
                type="button"
                onClick={handleMobileToolbarMoreToggle}
                title={moreControlsLabel}
                aria-label={moreControlsLabel}
                aria-controls="mobile-toolbar-actions"
                aria-expanded={mobileToolbarMoreOpen}
                data-mobile-toolbar-more="true"
                style={{
                  position: "relative",
                  zIndex: mobileToolbarMoreOpen ? 21 : undefined,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
                  background: mobileToolbarMoreOpen ? "var(--bg-selected)" : "none",
                  border: "none", borderRight: "1px solid var(--border)",
                  color: mobileToolbarMoreOpen ? "var(--text)" : "var(--text-muted)",
                  cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
                }}
              >
                {mobileToolbarMoreOpen ? (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <line x1="5" y1="5" x2="19" y2="19" /><line x1="19" y1="5" x2="5" y2="19" />
                  </svg>
                ) : (
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" />
                  </svg>
                )}
              </button>
            )}
            {!isNarrowMobile && toolbarActions(true)}
            {!isNarrowMobile && <DebugButton mobile layout={layout} showChat={showChat} />}
            {statsButton(true)}
            <FilePanelToggle mobile layout={layout} showChat={showChat} />
            {isNarrowMobile && mobileToolbarMoreOpen && (
              <div
                id="mobile-toolbar-actions"
                role="toolbar"
                aria-label={translate("chat.moreControls")}
                data-mobile-toolbar-actions="true"
                style={{
                  position: "absolute",
                  top: 0,
                  right: 0,
                  bottom: 0,
                  // Right of the Agents and More buttons, which stay in place.
                  left: `calc(2 * ${TOP_BAR_ICON_BUTTON_SIZE})`,
                  zIndex: 20,
                  display: "flex",
                  alignItems: "stretch",
                  // More buttons than a 320px phone fits (the Debug button made seven): scroll, never clip.
                  overflowX: "auto",
                  overflowY: "hidden",
                  scrollbarWidth: "none",
                  background: "color-mix(in srgb, var(--bg-panel) 94%, var(--bg))",
                  boxShadow: "4px 0 18px rgba(0,0,0,0.12)",
                  backdropFilter: "blur(10px)",
                }}
              >
                {toolbarActions(true)}
                <DebugButton mobile layout={layout} showChat={showChat} />
              </div>
            )}
          </div>
        )}
        {!isMobile && (
          <>
            {showTrustWarning && <ProjectTrustWarning mobileBanner={false} onOpen={onOpenTrustDialog} />}
            {toolbarActions(false)}
            <DebugButton mobile={false} layout={layout} showChat={showChat} />
            {statsButton(false)}
            <FilePanelToggle mobile={false} layout={layout} showChat={showChat} />
          </>
        )}
        {isMobile && branches.sessionHasBranches && (
          <BranchNavigator
            tree={branches.branchTree}
            activeLeafId={branches.branchActiveLeafId}
            onLeafChange={branches.handleBranchLeafChange}
            locked={branches.branchSwitchLocked}
            inline
            compact
            containerRef={topBarRef}
            open={activeTopPanel === "branches"}
            onToggle={() => toggleTopPanel("branches")}
            hasSession={showChat}
            hideInlineButton
          />
        )}
      </div>
      {children}
      {isMobile && showTrustWarning && <ProjectTrustWarning mobileBanner onOpen={onOpenTrustDialog} />}
    </div>
  );
}
