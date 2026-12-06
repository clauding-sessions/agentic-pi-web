import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "@/hooks/useRouter";
import { OpenSessionContext } from "@/hooks/useOpenSession";
import { SessionSidebar } from "./SessionSidebar";
import { ChatWindow } from "./ChatWindow";
import { NewSessionContextBar } from "./NewSessionContextBar";
import { SettingsPanel } from "./SettingsPanel";
import { ProjectTrustDialog } from "./ProjectTrustDialog";
import { AgentMiniStrip } from "./AgentMiniStrip";
import { MainPlaceholder } from "./app-shell/MainPlaceholder";
import { RightPanel } from "./app-shell/RightPanel";
import { SidebarContainer } from "./app-shell/SidebarContainer";
import { SidebarFooter } from "./app-shell/SidebarFooter";
import { TopBar } from "./app-shell/TopBar";
import { TopPanelDropdown } from "./app-shell/TopPanelDropdown";
import { useProjectTrust } from "@/hooks/useProjectTrust";
import { useBranchNavigation } from "@/hooks/useBranchNavigation";
import { useTheme } from "@/hooks/useTheme";
import { useFontPreferences } from "@/hooks/useFontPreferences";
import { useI18n } from "@/hooks/useI18n";
import { useViewportHeight } from "@/hooks/useViewportHeight";
import { useWindowTitle } from "@/hooks/useWindowTitle";
import { useAudio } from "@/hooks/useAudio";
import { setQuoteSelectionEnabled, useQuoteSelectionEnabled } from "@/hooks/useQuoteSelection";
import { useAgentStrip } from "@/hooks/app-shell/useAgentStrip";
import { useComposerInserts } from "@/hooks/app-shell/useComposerInserts";
import { useExplorerRefresh } from "@/hooks/app-shell/useExplorerRefresh";
import { useInitialNavigation } from "@/hooks/app-shell/useInitialNavigation";
import { useNewSessionBar } from "@/hooks/app-shell/useNewSessionBar";
import { usePanelTabs } from "@/hooks/app-shell/usePanelTabs";
import { useSessionCatalog } from "@/hooks/app-shell/useSessionCatalog";
import { useSessionLifecycle } from "@/hooks/app-shell/useSessionLifecycle";
import { useSessionNotifications } from "@/hooks/app-shell/useSessionNotifications";
import { useSettingsPanel } from "@/hooks/app-shell/useSettingsPanel";
import { useShellLayout, useShellLayoutFollowsChat } from "@/hooks/app-shell/useShellLayout";
import { useSideChats } from "@/hooks/app-shell/useSideChats";
import { useSystemInfo } from "@/hooks/app-shell/useSystemInfo";
import { useWorkspaceNavigation } from "@/hooks/app-shell/useWorkspaceNavigation";
import { getFileName } from "@/lib/files/file-paths";
import { startPageVisibilityTracking } from "@/lib/debug/page-debug";
import type { DebugClientSession } from "@/lib/debug/debug-types";
import type { ChatScrollPosition } from "@/lib/transcript/chat-scroll-position";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import type { SessionSidebarControl } from "@/lib/session-sidebar/control";
import type { AgentEndInfo } from "@/lib/agent-session/agent-session-types";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { sessionExportUrl } from "@/lib/api/sessions";
import { agentsButtonState } from "@/lib/sessions/session-family";

// The page: the session sidebar, the chat with its top bar, the right panel, and Settings. The
// state lives in the hooks of hooks/app-shell; this file wires them together.
export function AppShell() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Keep the system-theme subscription mounted for the lifetime of the app.
  useTheme();
  // Restore fonts even when Settings and the chat composer have not been opened.
  useFontPreferences();
  const { locale, t: translate } = useI18n();
  useViewportHeight();
  // Audio ownership lives here (not in ChatWindow) so the completion tone can
  // also fire for tasks finishing in a non-active workspace whose ChatWindow
  // is not mounted. ChatWindow receives the audio callbacks as props.
  const audio = useAudio();
  const quoteSelectionEnabled = useQuoteSelectionEnabled();

  const { initialNavigation, initialSessionId, initialLinkedSessionId, initialSessionRestored, setInitialSessionRestored } = useInitialNavigation(searchParams);
  const layout = useShellLayout({ sidebarCollapsed: initialNavigation.sidebarCollapsed });
  const { isMobile, setSidebarOpen, rightPanelOpen, setRightPanelOpen, rightPanelFullWidth, activeTopPanel, setActiveTopPanel, toggleTopPanel, closeSessionPanels } = layout;
  const catalog = useSessionCatalog();
  const { selectedSession, activeSessionFamily, runningSessionIds, refreshKey, setRefreshKey } = catalog;
  const tabs = usePanelTabs({
    isMobile, rightPanelOpen, setRightPanelOpen, setSidebarOpen, setActiveTopPanel,
    sessionCatalog: catalog.sessionCatalog, activeSessionFamily, selectedSessionId: selectedSession?.id,
    catalogLoaded: catalog.catalogLoaded, initialSessionRestored, runningSessionIds, setRefreshKey, translate,
  });

  const branches = useBranchNavigation();
  const systemInfo = useSystemInfo(activeTopPanel, toggleTopPanel);
  const { clearBranches } = branches;
  const { resetSystemInfo } = systemInfo;
  // Drops what the top bar showed of the last chat.
  const clearSessionView = useCallback(() => {
    clearBranches();
    resetSystemInfo();
  }, [clearBranches, resetSystemInfo]);

  const sidebarControlRef = useRef<SessionSidebarControl | null>(null);
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const navigation = useWorkspaceNavigation({
    router, isMobile, setSidebarOpen, selectedSession, setSelectedSession: catalog.setSelectedSession,
    sessionCatalog: catalog.sessionCatalog, initialNavigation, setInitialSessionRestored,
    changeFileWorkspace: tabs.changeFileWorkspace, clearSessionView, closeSessionPanels, chatInputRef,
  });
  const { activeCwd, effectiveNewSessionCwd, handleSelectSession, setSessionKey } = navigation;
  const lifecycle = useSessionLifecycle({
    router, setSelectedSession: catalog.setSelectedSession, selectedSessionRef: catalog.selectedSessionRef,
    setRefreshKey, initialLinkedSessionId, setInitialSessionRestored, navigation, clearSessionView, closeSessionPanels,
  });
  const sideChats = useSideChats({
    isMobile, translate,
    sessionCatalog: catalog.sessionCatalog,
    setSessionCatalog: catalog.setSessionCatalog,
    selectedSessionRef: catalog.selectedSessionRef,
    setRefreshKey, setActiveTopPanel,
    sideTabOwnerRef: tabs.sideTabOwnerRef,
    handleOpenSubagentTab: tabs.handleOpenSubagentTab,
    handleCloseFileTab: tabs.handleCloseFileTab,
    handleSelectSession,
    handleSessionDeleted: lifecycle.handleSessionDeleted,
  });
  const newSessionBar = useNewSessionBar({
    sidebarControlRef,
    newSessionBarFocusRef: navigation.newSessionBarFocusRef,
    freshComposer: selectedSession === null,
    effectiveNewSessionCwd,
  });
  const notifications = useSessionNotifications({
    locale, translate, selectedSession, handleSelectSession,
    soundEnabledRef: audio.soundEnabledRef,
    playDoneSound: audio.playDoneSound,
  });
  const { explorerRefreshKey, handleExplorerRefresh, handleToolEnd } = useExplorerRefresh();
  const inserts = useComposerInserts({ chatInputRef, isMobile, setRightPanelOpen, setSidebarOpen });
  const agentStrip = useAgentStrip(activeSessionFamily, selectedSession?.id, layout.agentsButtonRef);

  // Session stats and context fill: reported by the chat, shown in the top bar.
  const [sessionStats, setSessionStats] = useState<SessionStatsInfo | null>(null);
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  const sessionScrollPositionsRef = useRef(new Map<string, ChatScrollPosition>());
  const handleSessionScrollPositionChange = useCallback((sessionId: string, position: ChatScrollPosition) => {
    sessionScrollPositionsRef.current.set(sessionId, position);
  }, []);
  // The debug panel's reader of the chat's own state: kept in a ref, so registering renders
  // nothing, and read only by the open panel (DebugPanel), never on AppShell's renders.
  const debugSnapshotReaderRef = useRef<(() => DebugClientSession) | null>(null);
  const handleDebugSnapshotReaderChange = useCallback((reader: (() => DebugClientSession) | null) => {
    debugSnapshotReaderRef.current = reader;
  }, []);
  // The panel reports the page's visibility history from the first mount on, opened or not.
  useEffect(() => {
    startPageVisibilityTracking();
  }, []);

  const settings = useSettingsPanel();
  const { modelsRefreshKey, openSettingsSection } = settings;

  // A quoted session's title in the transcript opens it here, as its sidebar
  // row does: the sidebar holds the list and the pick rules (side chats).
  const openSessionInPage = useCallback(
    (sessionId: string) => sidebarControlRef.current?.openSession(sessionId) ?? false,
    [],
  );

  const { notifyAgentEnd } = notifications;
  const handleAgentEnd = useCallback((end: AgentEndInfo) => {
    // The sidebar's reload merges the selected session's new row into it
    // (handleSessionsChange), so no list fetch of its own here.
    setRefreshKey((k) => k + 1);
    handleExplorerRefresh();
    notifyAgentEnd(end);
  }, [handleExplorerRefresh, notifyAgentEnd, setRefreshKey]);

  const handleViewFullHistory = useCallback(() => {
    if (!selectedSession) return;
    window.open(sessionExportUrl(selectedSession.id), "_blank", "noopener,noreferrer");
  }, [selectedSession]);

  const showChat = selectedSession !== null || effectiveNewSessionCwd !== null;
  const projectTrustCwd = selectedSession?.cwd ?? effectiveNewSessionCwd;
  // While restoring initial session from URL, don't show the placeholder
  const showPlaceholder = initialSessionRestored && !showChat;
  useShellLayoutFollowsChat(layout, {
    hasBranches: branches.sessionHasBranches,
    hasFamily: Boolean(activeSessionFamily),
    showChat,
    sessionId: selectedSession?.id,
    newSessionDraftId: navigation.newSessionDraftId,
  });

  const projectTrust = useProjectTrust(projectTrustCwd, () => {
    settings.refreshModels();
    setSessionKey((key) => key + 1);
  });

  const activeCwdName = activeCwd ? getFileName(activeCwd) || activeCwd : null;
  const windowTitle = activeCwdName ? `${activeCwdName} - Pi2Web` : "Pi2Web";
  useWindowTitle(windowTitle);

  return (
    <OpenSessionContext.Provider value={openSessionInPage}>
    <div style={{
      display: "flex",
      width: "100%",
      height: "var(--app-viewport-height, 100dvh)",
      paddingLeft: "env(safe-area-inset-left)",
      paddingRight: "env(safe-area-inset-right)",
      overflow: "hidden",
      background: "var(--bg)",
    }}>
      <SidebarContainer layout={layout}>
        <SessionSidebar
          selectedSessionId={selectedSession?.id ?? null}
          onSelectSession={handleSelectSession}
          onSelectSideChat={sideChats.handleSelectSideChat}
          onNewSession={navigation.handleNewSession}
          controlRef={sidebarControlRef}
          onNewSessionContextChange={newSessionBar.handleSidebarNewSessionContext}
          initialSessionId={initialSessionId}
          initialSessionLinked={initialLinkedSessionId !== null}
          skipInitialProjectSelection={initialNavigation.requestedCwd !== null}
          onInitialRestoreDone={lifecycle.handleInitialRestoreDone}
          refreshKey={refreshKey}
          onSessionDeleted={lifecycle.handleSessionDeleted}
          selectedCwd={selectedSession?.cwd ?? navigation.newSessionCwd ?? null}
          onCwdChange={navigation.handleCwdChange}
          onOpenFile={tabs.handleOpenFile}
          onFileEntryMoved={tabs.handleFileEntryMoved}
          onFileEntryDeleted={tabs.handleFileEntryDeleted}
          explorerRefreshKey={explorerRefreshKey}
          onExplorerRefresh={handleExplorerRefresh}
          onAtMention={inserts.handleAtMention}
          onAtMentions={inserts.handleAtMentions}
          onInsertSessionReference={inserts.handleInsertSessionReference}
          onBackgroundTaskDone={notifications.handleBackgroundTaskDone}
          hiddenFinishedSessionIds={notifications.hiddenFinishedSessionIds}
          onRunningSessionIdsChange={catalog.handleRunningSessionIdsChange}
          onSessionsChange={catalog.handleSessionsChange}
        />
        <SidebarFooter
          projectCwd={projectTrustCwd}
          onOpenSection={openSettingsSection}
          onOpenSettings={() => settings.openSettings(projectTrustCwd)}
        />
      </SidebarContainer>

      {/* Center: chat */}
      <div inert={rightPanelFullWidth} className="pw-main" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0 }}>
        <TopBar
          layout={layout}
          showChat={showChat}
          hasSession={Boolean(selectedSession)}
          onViewFullHistory={handleViewFullHistory}
          agents={agentsButtonState(activeSessionFamily, runningSessionIds, translate)}
          branches={branches}
          systemInfo={systemInfo}
          sessionStats={sessionStats}
          contextUsage={contextUsage}
          untrustedProject={Boolean(projectTrust.projectTrust?.requiresTrust && !projectTrust.projectTrust.trusted)}
          onOpenTrustDialog={projectTrust.openProjectTrustDialog}
        >
          <TopPanelDropdown
            layout={layout}
            family={activeSessionFamily}
            selectedSession={selectedSession}
            sessions={catalog.sessionsWithSelection}
            runningSessionIds={runningSessionIds}
            onSelectSession={handleSelectSession}
            openSubagentTabIds={tabs.openSubagentTabIds}
            onToggleSubagentTab={tabs.handleToggleSubagentTab}
            onNewSideChat={sideChats.handleNewSideChat}
            onDeleteSideChat={sideChats.handleDeleteSideChat}
            systemInfo={systemInfo}
            sessionStats={sessionStats}
            contextUsage={contextUsage}
            debugSnapshotReaderRef={debugSnapshotReaderRef}
          />
          {agentStrip.agentStripMembers && activeSessionFamily && selectedSession && activeTopPanel !== "agents" && (
            <AgentMiniStrip
              rootSession={activeSessionFamily.root}
              members={agentStrip.agentStripMembers}
              selectedSessionId={selectedSession.id}
              runningSessionIds={runningSessionIds}
              onSelectSession={handleSelectSession}
              locked={agentStrip.agentStripLocked}
              onToggleLock={agentStrip.handleToggleAgentStripLock}
            />
          )}
        </TopBar>

        {/* Chat content */}
        <div style={{ flex: 1, overflow: "hidden", position: "relative" }}>
          {showChat ? (
            <ChatWindow
              key={navigation.sessionKey}
              session={selectedSession}
              searchTarget={navigation.searchTarget?.sessionId === selectedSession?.id ? navigation.searchTarget : null}
              onSearchTargetHandled={navigation.handleSearchTargetHandled}
              initialScrollPosition={selectedSession ? sessionScrollPositionsRef.current.get(selectedSession.id) ?? null : null}
              onScrollPositionChange={handleSessionScrollPositionChange}
              sessionRunning={Boolean(selectedSession && runningSessionIds.has(selectedSession.id))}
              newSessionCwd={effectiveNewSessionCwd}
              newSessionDraftKey={navigation.newSessionDraftKey}
              newSessionContextBar={newSessionBar.bar && <NewSessionContextBar mobile={isMobile} {...newSessionBar.bar} />}
              initialNewSessionChoices={selectedSession === null ? navigation.carriedNewSessionChoices : null}
              onNewSessionChoicesChange={navigation.handleNewSessionChoicesChange}
              onAgentEnd={handleAgentEnd}
              onSessionEnded={sideChats.handleSessionEnded}
              onToolEnd={handleToolEnd}
              onAttentionNeeded={notifications.handleAttentionNeeded}
              onSessionCreated={lifecycle.handleSessionCreated}
              onSessionForked={lifecycle.handleSessionForked}
              onSideSession={sideChats.handleSideSession}
              modelsRefreshKey={modelsRefreshKey}
              chatInputRef={chatInputRef}
              onBranchDataChange={branches.handleBranchDataChange}
              onSystemPromptChange={systemInfo.handleSystemPromptChange}
              onSystemToolsChange={systemInfo.handleSystemToolsChange}
              onSystemInfoLoaderChange={systemInfo.handleSystemInfoLoaderChange}
              onDebugSnapshotReaderChange={handleDebugSnapshotReaderChange}
              onSessionStatsChange={setSessionStats}
              onSessionStatsPanelOpen={layout.openSessionStatsPanel}
              onOpenSettings={openSettingsSection}
              onContextUsageChange={setContextUsage}
              onOpenFile={tabs.handleOpenLinkedFile}
              onFilesUploaded={handleExplorerRefresh}
              onOpenSubagent={tabs.handleOpenSubagentTab}
              quoteSelectionEnabled={quoteSelectionEnabled}
              soundEnabled={audio.soundEnabled}
              onSoundToggle={audio.onSoundToggle}
              playDoneSound={audio.playDoneSound}
              unlockAudio={audio.unlockAudio}
              holdAudio={audio.holdAudio}
            />
          ) : (
            <MainPlaceholder
              initialCwdStatus={navigation.initialCwdStatus}
              requestedCwd={initialNavigation.requestedCwd}
              initialCwdError={navigation.initialCwdError}
              showPlaceholder={showPlaceholder}
              hasProject={activeCwd !== null}
            />
          )}
        </div>
      </div>

      <RightPanel
        layout={layout}
        tabs={tabs}
        sideChats={sideChats}
        audio={audio}
        activeCwd={activeCwd}
        explorerRefreshKey={explorerRefreshKey}
        runningSessionIds={runningSessionIds}
        modelsRefreshKey={modelsRefreshKey}
        quoteSelectionEnabled={quoteSelectionEnabled}
        onSessionForked={lifecycle.handleSessionForked}
        onOpenSettings={openSettingsSection}
        onToolEnd={handleToolEnd}
        onFilesUploaded={handleExplorerRefresh}
        onAtMention={inserts.handleAtMention}
        onMentionLines={inserts.handleFileLineMention}
      />
    </div>
    {settings.settingsSection && (
      <SettingsPanel
        cwd={projectTrustCwd}
        sessionId={selectedSession?.id ?? null}
        initialSection={settings.settingsSection}
        openAtHome={settings.settingsOpenAtHome}
        quoteSelectionEnabled={quoteSelectionEnabled}
        onQuoteSelectionChange={setQuoteSelectionEnabled}
        onClose={settings.closeSettings}
        onSessionReloaded={() => setSessionKey((key) => key + 1)}
        projectTrust={projectTrust.projectTrust}
        onOpenTrustDialog={projectTrust.openProjectTrustDialog}
        onProjectTrustChanged={projectTrust.handleProjectTrustChanged}
      />
    )}
    {/* After Settings, so it opens above it (z-index 1100 over 1000) when Settings › MCP asks for it. */}
    {projectTrust.projectTrustDialogOpen && projectTrustCwd && (
      <ProjectTrustDialog
        cwd={projectTrustCwd}
        busy={projectTrust.projectTrustBusy}
        error={projectTrust.projectTrustError}
        onCancel={projectTrust.closeProjectTrustDialog}
        onConfirm={() => void projectTrust.handleTrustProject()}
        onStatus={projectTrust.setProjectTrust}
      />
    )}
    </OpenSessionContext.Provider>
  );
}
