import type { RefObject } from "react";
import { AgentSessionPanel } from "@/components/AgentSessionPanel";
import { DebugPanel, DebugPanelBoundary } from "@/components/DebugPanel";
import { SystemPromptPanel } from "@/components/SystemPromptPanel";
import { ToolDefinitionsPanel } from "@/components/ToolDefinitionsPanel";
import { SessionInfoPanel } from "./SessionInfoPanel";
import { useI18n } from "@/hooks/useI18n";
import type { ShellLayout } from "@/hooks/app-shell/useShellLayout";
import type { useSystemInfo } from "@/hooks/app-shell/useSystemInfo";
import type { DebugClientSession } from "@/lib/debug/debug-types";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import type { SessionFamily } from "@/lib/sessions/session-family";
import { focusIfLost } from "@/lib/layout/stacked-dialog";
import type { SessionInfo } from "@/lib/types";

interface Props {
  layout: ShellLayout;
  family: SessionFamily | null;
  selectedSession: SessionInfo | null;
  sessions: SessionInfo[];
  runningSessionIds: ReadonlySet<string>;
  onSelectSession: (session: SessionInfo) => void;
  openSubagentTabIds: ReadonlySet<string>;
  onToggleSubagentTab: (sessionId: string, label: string, side?: boolean) => void;
  onNewSideChat: (rootId: string) => Promise<string | null>;
  onDeleteSideChat: (sessionId: string, root: SessionInfo) => Promise<string | null>;
  systemInfo: ReturnType<typeof useSystemInfo>;
  sessionStats: SessionStatsInfo | null;
  contextUsage: ContextUsage | null;
  debugSnapshotReaderRef: RefObject<(() => DebugClientSession) | null>;
}

// The top bar's dropdown: one panel at a time, under the bar (lib/layout/top-panel.ts places it).
export function TopPanelDropdown({
  layout,
  family,
  selectedSession,
  sessions,
  runningSessionIds,
  onSelectSession,
  openSubagentTabIds,
  onToggleSubagentTab,
  onNewSideChat,
  onDeleteSideChat,
  systemInfo,
  sessionStats,
  contextUsage,
  debugSnapshotReaderRef,
}: Props) {
  const { t: translate } = useI18n();
  const { activeTopPanel, agentsButtonRef, closeDebugPanel, isMobile, setActiveTopPanel, topPanelPos } = layout;
  if (!activeTopPanel || !topPanelPos) return null;
  return (
    <div style={{
      position: "fixed",
      top: topPanelPos.top,
      left: topPanelPos.left,
      width: topPanelPos.width,
      maxHeight: `calc(100dvh - ${topPanelPos.top}px)`,
      overflowY: "auto",
      zIndex: 500,
    }}>
      {activeTopPanel === "agents" && family && selectedSession && (
        <AgentSessionPanel
          rootSession={family.root}
          subagents={family.subagents}
          selectedSessionId={selectedSession.id}
          runningSessionIds={runningSessionIds}
          // A pick closes the switcher, so the strip (where it shows) takes over at once.
          onSelectSession={(session) => {
            setActiveTopPanel(null);
            onSelectSession(session);
            requestAnimationFrame(() => focusIfLost(document, agentsButtonRef.current));
          }}
          openSubagentTabIds={openSubagentTabIds}
          onToggleSubagentTab={onToggleSubagentTab}
          onNewSideChat={() => onNewSideChat(family.root.id)}
          onDeleteSideChat={(sessionId) => onDeleteSideChat(sessionId, family.root)}
        />
      )}
      {activeTopPanel === "system" && (
        <SystemPromptPanel loading={systemInfo.systemInfoLoading} prompt={systemInfo.systemPrompt} translate={translate} />
      )}
      {activeTopPanel === "tools" && (
        <ToolDefinitionsPanel loading={systemInfo.systemInfoLoading} tools={systemInfo.systemTools} translate={translate} />
      )}
      {activeTopPanel === "session" && (
        <SessionInfoPanel sessionStats={sessionStats} session={selectedSession} contextUsage={contextUsage} isMobile={isMobile} />
      )}
      {activeTopPanel === "debug" && (
        <DebugPanelBoundary fallback={translate("debug.failed")}>
          <DebugPanel
            readerRef={debugSnapshotReaderRef}
            selectedSessionId={selectedSession?.id ?? null}
            sessions={sessions}
            onClose={closeDebugPanel}
          />
        </DebugPanelBoundary>
      )}
    </div>
  );
}
