import type { CSSProperties } from "react";
import { FileViewer } from "@/components/FileViewer";
import { SessionChatPanel } from "@/components/SessionChatPanel";
import { TabBar } from "@/components/TabBar";
import { useI18n } from "@/hooks/useI18n";
import type { useAudio } from "@/hooks/useAudio";
import type { usePanelTabs } from "@/hooks/app-shell/usePanelTabs";
import type { ShellLayout } from "@/hooks/app-shell/useShellLayout";
import type { useSideChats } from "@/hooks/app-shell/useSideChats";
import { getFileName } from "@/lib/files/file-paths";
import type { SettingsSection } from "@/lib/settings/settings-navigation";
import { TOP_BAR_ICON_BUTTON_SIZE } from "@/lib/layout/top-panel";
import type { SessionInfo } from "@/lib/types";

interface Props {
  layout: ShellLayout;
  tabs: ReturnType<typeof usePanelTabs>;
  sideChats: ReturnType<typeof useSideChats>;
  audio: ReturnType<typeof useAudio>;
  activeCwd: string | null;
  explorerRefreshKey: number;
  runningSessionIds: ReadonlySet<string>;
  modelsRefreshKey: number;
  quoteSelectionEnabled: boolean;
  onSessionForked: (newSessionId: string, session?: SessionInfo) => void;
  onOpenSettings: (section: SettingsSection) => void;
  onToolEnd: (toolName: string) => void;
  onFilesUploaded: () => void;
  onAtMention: (path: string, isDir: boolean) => void;
  onMentionLines: (relativePath: string, startLine: number, endLine: number) => void;
}

// The right panel: its tabs (files, subagents, side chats), and the active one's viewer or chat.
// Always mounted, so its width animates (CSS); only the active tab's view is.
export function RightPanel({
  layout,
  tabs,
  sideChats,
  audio,
  activeCwd,
  explorerRefreshKey,
  runningSessionIds,
  modelsRefreshKey,
  quoteSelectionEnabled,
  onSessionForked,
  onOpenSettings,
  onToolEnd,
  onFilesUploaded,
  onAtMention,
  onMentionLines,
}: Props) {
  const { t: translate } = useI18n();
  const { handleRightPanelExpandToggle, isMobile, rightPanelFullWidth, rightPanelOpen, rightPanelResizer, setRightPanelOpen } = layout;
  const { activeAgentTab, activeFileTab, fileWorkspaceGeneration } = tabs;
  return (
    <>
      <div
        aria-hidden="true"
        className={`right-panel-overlay-backdrop${rightPanelOpen ? " is-open" : ""}`}
        onClick={() => setRightPanelOpen(false)}
      />
      {rightPanelOpen && (
        <div
          {...rightPanelResizer.separatorProps}
          inert={rightPanelFullWidth}
          aria-controls="file-panel"
          className={`panel-resize-handle right-panel-resize-handle${rightPanelResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="right-panel"
          title={`${translate("layout.resizeFilePanel")}: ${translate("layout.resizeHint")}`}
        />
      )}
      <div
        ref={rightPanelResizer.panelRef}
        id="file-panel"
        className={`right-panel-container${rightPanelOpen ? " right-panel-open" : " right-panel-closed"}${rightPanelFullWidth ? " right-panel-full-width" : ""}${rightPanelResizer.isResizing ? " right-panel-resizing" : ""}`}
        style={{
          "--right-panel-width": `${rightPanelResizer.width}px`,
          display: "flex",
          flexDirection: "column",
          borderLeft: "1px solid var(--border)",
          background: "var(--bg)",
        } as CSSProperties}
      >
        <div className="pw-panel-head" style={{
          display: "flex",
          alignItems: "center",
          flexShrink: 0,
          height: "calc(var(--top-bar-height) + env(safe-area-inset-top))",
          paddingTop: "env(safe-area-inset-top)",
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--border)",
        }}>
          <div style={{ flex: 1, overflow: "hidden" }}>
            <TabBar
              tabs={tabs.panelTabs}
              activeTabId={tabs.activeFileTabId ?? ""}
              onSelectTab={tabs.setActiveFileTabId}
              onCloseTab={tabs.handleCloseFileTab}
              onReorderTab={tabs.handleReorderTab}
            />
          </div>
          <button
            type="button"
            className="file-panel-expand-button"
            onClick={handleRightPanelExpandToggle}
            aria-controls="file-panel"
            aria-pressed={rightPanelFullWidth}
            title={translate(rightPanelFullWidth ? "files.restorePanelWidth" : "files.expandPanel")}
            aria-label={translate(rightPanelFullWidth ? "files.restorePanelWidth" : "files.expandPanel")}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={rightPanelFullWidth
                ? "M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"
                : "M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 3l6 6m12-6-6 6M3 21l6-6m12 6-6-6"} />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => setRightPanelOpen(false)}
            aria-controls="file-panel"
            aria-expanded={rightPanelOpen}
            title={translate("files.hidePanel")}
            aria-label={translate("files.hidePanel")}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
              background: "var(--bg-selected)", border: "none", borderLeft: "1px solid var(--border)",
              color: "var(--text)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s",
            }}
            onMouseEnter={(event) => { event.currentTarget.style.color = "var(--accent)"; }}
            onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text)"; }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" />
            </svg>
          </button>
        </div>

        {/* Only the active viewer is mounted. Lightweight per-tab state is restored on activation. */}
        <div style={{ flex: 1, minHeight: 0, overflow: "hidden", paddingBottom: "env(safe-area-inset-bottom)" }}>
          {activeFileTab?.filePath ? (
            <FileViewer
              key={`${fileWorkspaceGeneration}:${activeFileTab.id}:${activeFileTab.viewerRevision ?? 0}`}
              filePath={activeFileTab.filePath}
              cwd={activeCwd ?? undefined}
              sourceSessionId={activeFileTab.sourceSessionId}
              gitRefreshKey={explorerRefreshKey}
              initialDisplayMode={activeFileTab.initialDisplayMode}
              initialPage={activeFileTab.page}
              initialLines={activeFileTab.lines}
              initialState={activeFileTab.viewerState}
              watchEnabled={rightPanelOpen}
              onStateChange={(viewerState) => tabs.handleFileViewerStateChange(
                fileWorkspaceGeneration,
                activeFileTab.id,
                activeFileTab.viewerRevision ?? 0,
                viewerState,
              )}
              onMentionLines={rightPanelOpen ? onMentionLines : undefined}
              onAtMention={onAtMention}
              onOpenFile={(filePath, target) => tabs.handleOpenFile(
                filePath,
                getFileName(filePath),
                { sourceSessionId: activeFileTab.sourceSessionId, target },
              )}
            />
          ) : !activeAgentTab ? (
            <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)", fontSize: 12 }}>
              {translate("files.noneOpen")}
            </div>
          ) : null}
          {activeAgentTab && (
            <SessionChatPanel
              key={activeAgentTab.sessionId}
              sessionId={activeAgentTab.sessionId}
              onSessionEnded={sideChats.handleSessionEnded}
              running={runningSessionIds.has(activeAgentTab.sessionId)}
              initialPrompt={sideChats.sideChatPrompts[activeAgentTab.sessionId]}
              onInitialPromptConsumed={() => sideChats.consumeSideChatPrompt(activeAgentTab.sessionId)}
              modelsRefreshKey={modelsRefreshKey}
              quoteSelectionEnabled={quoteSelectionEnabled}
              onOpenFile={tabs.handleOpenLinkedFile}
              onOpenSubagent={tabs.handleOpenSubagentTab}
              onSessionForked={(newSessionId, session) => {
                if (isMobile) setRightPanelOpen(false);
                onSessionForked(newSessionId, session);
              }}
              onOpenSettings={onOpenSettings}
              onToolEnd={onToolEnd}
              onFilesUploaded={onFilesUploaded}
              soundEnabled={audio.soundEnabled}
              onSoundToggle={audio.onSoundToggle}
              playDoneSound={audio.playDoneSound}
              unlockAudio={audio.unlockAudio}
              holdAudio={audio.holdAudio}
            />
          )}
        </div>
      </div>
    </>
  );
}
