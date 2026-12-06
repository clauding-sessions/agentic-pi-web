// The right panel's tabs: open files, subagents and side chats. File tabs belong to a project and
// are parked while another one is shown (#281); subagent tabs stay within a project; side tabs
// follow their main session and are kept per main session in sessionStorage.

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { FileLinkTarget } from "@/lib/markdown/file-links";
import { getFileName } from "@/lib/files/file-paths";
import {
  agentTabId,
  dropDeletedFileTabs,
  isAgentTabId,
  lastAgentTabId,
  openFileTab,
  retargetFileTabId,
  retargetFileTabs,
  saveFileViewerState,
  saveParkedFileViewerState,
  switchFileWorkspace,
  type ParkedFileWorkspace,
  type Tab,
} from "@/lib/files/file-tab-state";
import type { FileViewerState } from "@/lib/file-viewer/state";
import type { Translate } from "@/lib/i18n/types";
import { movePanelTab, orderPanelTabs } from "@/lib/layout/panel-tab-order";
import { sideChatTitle, type SessionFamily } from "@/lib/sessions/session-family";
import { restoreSideTabs, sideTabsKey } from "@/lib/layout/side-tab-state";
import type { TopPanel } from "@/lib/layout/top-panel";
import type { SessionInfo } from "@/lib/types";

export interface AgentTab {
  sessionId: string;
  label: string;
  side?: boolean;
}

export interface PanelTabsOptions {
  isMobile: boolean;
  rightPanelOpen: boolean;
  setRightPanelOpen: Dispatch<SetStateAction<boolean>>;
  setSidebarOpen: Dispatch<SetStateAction<boolean>>;
  setActiveTopPanel: Dispatch<SetStateAction<TopPanel | null>>;
  sessionCatalog: SessionInfo[];
  activeSessionFamily: SessionFamily | null;
  selectedSessionId: string | undefined;
  catalogLoaded: boolean;
  initialSessionRestored: boolean;
  runningSessionIds: Set<string>;
  setRefreshKey: Dispatch<SetStateAction<number>>;
  translate: Translate;
}

export function usePanelTabs({
  isMobile,
  rightPanelOpen,
  setRightPanelOpen,
  setSidebarOpen,
  setActiveTopPanel,
  sessionCatalog,
  activeSessionFamily,
  selectedSessionId,
  catalogLoaded,
  initialSessionRestored,
  runningSessionIds,
  setRefreshKey,
  translate,
}: PanelTabsOptions) {
  // Files unmount when inactive.
  const [fileTabs, setFileTabs] = useState<Tab[]>([]);
  const [activeFileTabId, setActiveFileTabId] = useState<string | null>(null);
  const fileWorkspaceStatesRef = useRef(new Map<string, ParkedFileWorkspace>());
  // Bumped on every workspace switch. The active viewer reports its state as
  // it unmounts, tagged with the generation it rendered in, so the report of a
  // tab just parked goes to its workspace, not to a same-path tab restored.
  const [fileWorkspaceGeneration, setFileWorkspaceGeneration] = useState(0);
  const fileWorkspaceGenerationRef = useRef(0);
  // Subagent tabs remain open within a project; side tabs follow their main session.
  const [agentTabs, setAgentTabs] = useState<AgentTab[]>([]);
  const sideTabOwnerRef = useRef<string | null>(null);
  const sideTabsReadyRef = useRef(false);
  const sideTabsSavedOnWorkspaceSwitchRef = useRef(false);
  const [panelTabOrder, setPanelTabOrder] = useState<string[]>([]);
  const panelTabs: Tab[] = orderPanelTabs([
    ...fileTabs,
    ...agentTabs.map((tab) => {
      const session = tab.side ? sessionCatalog.find((item) => item.id === tab.sessionId) : undefined;
      const label = session ? sideChatTitle(session, translate("agentSwitcher.sideChat"), activeSessionFamily?.subagents ?? []) : tab.label;
      return {
        id: agentTabId(tab.sessionId),
        label,
        filePath: label,
        kind: (tab.side ? "side" : "agent") as "agent" | "side",
      };
    }),
  ], panelTabOrder);
  // A closed tab leaves the saved order, so reopening it appends it like any new tab.
  const panelTabIds = panelTabs.map((tab) => tab.id).join("\n");
  useEffect(() => {
    const open = new Set(panelTabIds.split("\n"));
    setPanelTabOrder((order) => order.every((id) => open.has(id)) ? order : order.filter((id) => open.has(id)));
  }, [panelTabIds]);
  const handleReorderTab = (source: string, target: string, after: boolean) => {
    setPanelTabOrder(movePanelTab(panelTabs.map((tab) => tab.id), source, target, after));
  };

  const rememberSideTabs = useCallback((key: string) => {
    try {
      const tabs = agentTabs.filter((tab) => tab.side);
      // A session without side tabs keeps no entry: one per visited session otherwise.
      if (!tabs.length) {
        window.sessionStorage.removeItem(sideTabsKey(key));
        return;
      }
      window.sessionStorage.setItem(sideTabsKey(key), JSON.stringify({
        tabs,
        activeId: tabs.some((tab) => agentTabId(tab.sessionId) === activeFileTabId) ? activeFileTabId : null,
        open: rightPanelOpen,
      }));
    } catch { /* storage is optional */ }
  }, [agentTabs, activeFileTabId, rightPanelOpen]);

  const handleFileViewerStateChange = useCallback((
    generation: number,
    tabId: string,
    viewerRevision: number,
    viewerState: FileViewerState,
  ) => {
    if (generation !== fileWorkspaceGenerationRef.current) {
      saveParkedFileViewerState(fileWorkspaceStatesRef.current, generation, tabId, viewerRevision, viewerState);
      return;
    }
    setFileTabs((prev) => saveFileViewerState(prev, tabId, viewerRevision, viewerState));
  }, []);

  const changeFileWorkspace = useCallback((currentKey: string | null, nextKey: string) => {
    if (currentKey === nextKey) return;
    const activeFileId = activeFileTabId?.startsWith("file:") ? activeFileTabId : null;
    const next = switchFileWorkspace(fileWorkspaceStatesRef.current, currentKey, nextKey, {
      tabs: fileTabs,
      activeTabId: activeFileId,
      open: rightPanelOpen && Boolean(activeFileId),
    }, fileWorkspaceGenerationRef.current);
    fileWorkspaceGenerationRef.current += 1;
    setFileWorkspaceGeneration(fileWorkspaceGenerationRef.current);
    setFileTabs(next.tabs);
    // Subagent tabs are project-scoped; side tabs are saved under their main session.
    setAgentTabs((tabs) => tabs.filter((tab) => tab.side));
    if (sideTabsReadyRef.current && sideTabOwnerRef.current) {
      rememberSideTabs(sideTabOwnerRef.current);
      sideTabsSavedOnWorkspaceSwitchRef.current = true;
    }
    setActiveFileTabId(next.activeTabId);
    setRightPanelOpen(next.open);
  }, [activeFileTabId, fileTabs, rememberSideTabs, rightPanelOpen, setRightPanelOpen]);

  const sideTabOwner = activeSessionFamily?.root.id ?? null;
  useEffect(() => {
    if (!catalogLoaded || !initialSessionRestored) return;
    const previous = sideTabOwnerRef.current;
    if (!sideTabsReadyRef.current || previous !== sideTabOwner) {
      if (sideTabsReadyRef.current && previous && !sideTabsSavedOnWorkspaceSwitchRef.current) rememberSideTabs(previous);
      sideTabsSavedOnWorkspaceSwitchRef.current = false;
      sideTabsReadyRef.current = true;
      sideTabOwnerRef.current = sideTabOwner;
      let restored = { tabs: [] as { sessionId: string; label: string; side: true }[], activeId: null as string | null, open: false };
      if (sideTabOwner) {
        try { restored = restoreSideTabs(window.sessionStorage.getItem(sideTabsKey(sideTabOwner)), sideTabOwner, sessionCatalog); }
        catch { /* storage is optional */ }
      }
      setAgentTabs((tabs) => [...tabs.filter((tab) => !tab.side), ...restored.tabs]);
      const nextId = selectedSessionId && restored.activeId === agentTabId(selectedSessionId) ? null : restored.activeId;
      if (nextId || !activeFileTabId || isAgentTabId(activeFileTabId)) {
        setActiveFileTabId(nextId ?? fileTabs.at(-1)?.id ?? null);
        setRightPanelOpen(nextId ? restored.open : Boolean(fileTabs.length) && rightPanelOpen);
      }
      return;
    }
    if (sideTabOwner) rememberSideTabs(sideTabOwner);
    sideTabsSavedOnWorkspaceSwitchRef.current = false;
  }, [activeFileTabId, catalogLoaded, fileTabs, initialSessionRestored, rememberSideTabs, rightPanelOpen, selectedSessionId, sessionCatalog, setRightPanelOpen, sideTabOwner]);

  const handleOpenFile = useCallback((
    filePath: string,
    fileName: string,
    options?: { sourceSessionId?: string | null; modeHint?: "diff"; target?: FileLinkTarget },
  ) => {
    const sourceSessionId = options?.sourceSessionId;
    const modeHint = options?.modeHint;
    const tabId = `file:${filePath}`;
    setFileTabs((prev) => openFileTab(prev, {
      fileName,
      filePath,
      modeHint,
      page: options?.target?.page,
      lines: options?.target?.lines,
      sourceSessionId,
      tabId,
    }));
    setActiveFileTabId(tabId);
    setRightPanelOpen(true);
    // On mobile the file panel is full-screen; close the drawer so it shows.
    if (isMobile) setSidebarOpen(false);
  }, [isMobile, setRightPanelOpen, setSidebarOpen]);

  // The explorer moved, renamed or deleted an entry: open tabs of it (or of
  // anything below a folder) follow it or close, parked workspaces included.
  const handleFileEntryMoved = useCallback((from: string, to: string) => {
    setFileTabs((prev) => retargetFileTabs(prev, from, to));
    setActiveFileTabId((id) => (id ? retargetFileTabId(id, from, to) : id));
    setPanelTabOrder((order) => order.map((id) => retargetFileTabId(id, from, to)));
    for (const [key, workspace] of fileWorkspaceStatesRef.current) {
      fileWorkspaceStatesRef.current.set(key, {
        ...workspace,
        tabs: retargetFileTabs(workspace.tabs, from, to),
        activeTabId: workspace.activeTabId ? retargetFileTabId(workspace.activeTabId, from, to) : null,
      });
    }
  }, []);

  const handleFileEntryDeleted = useCallback((deleted: string) => {
    const remaining = dropDeletedFileTabs(fileTabs, deleted);
    if (remaining !== fileTabs) {
      setFileTabs(remaining);
      setActiveFileTabId((id) => {
        if (!id || remaining.some((tab) => tab.id === id) || !id.startsWith("file:")) return id;
        return remaining.at(-1)?.id ?? lastAgentTabId(agentTabs);
      });
      if (remaining.length === 0 && agentTabs.length === 0) setRightPanelOpen(false);
    }
    for (const [key, workspace] of fileWorkspaceStatesRef.current) {
      const tabs = dropDeletedFileTabs(workspace.tabs, deleted);
      if (tabs === workspace.tabs) continue;
      const activeTabId = tabs.some((tab) => tab.id === workspace.activeTabId) ? workspace.activeTabId : tabs.at(-1)?.id ?? null;
      fileWorkspaceStatesRef.current.set(key, { ...workspace, tabs, activeTabId, open: workspace.open && activeTabId !== null });
    }
  }, [agentTabs, fileTabs, setRightPanelOpen]);

  const handleOpenLinkedFile = useCallback((filePath: string, target?: FileLinkTarget) => {
    handleOpenFile(filePath, getFileName(filePath), { sourceSessionId: selectedSessionId ?? null, target });
  }, [handleOpenFile, selectedSessionId]);

  // Subagent work opens in a right-panel tab instead of hijacking the main chat.
  const handleOpenSubagentTab = useCallback((sessionId: string, label: string, side?: boolean) => {
    setAgentTabs((prev) => prev.some((tab) => tab.sessionId === sessionId)
      ? prev
      : [...prev, { sessionId, label, ...(side ? { side: true } : {}) }]);
    setActiveFileTabId(agentTabId(sessionId));
    setRightPanelOpen(true);
    if (isMobile) setSidebarOpen(false);
  }, [isMobile, setRightPanelOpen, setSidebarOpen]);

  // The agent switcher's side-panel button: opens a subagent's tab, or closes
  // it when the open panel already has it (the panel closes with its last tab).
  // The switcher stays open beside the panel, except on phones, where the
  // panel covers the chat.
  const openSubagentTabIds = useMemo(
    () => new Set(rightPanelOpen ? agentTabs.map((tab) => tab.sessionId) : []),
    [agentTabs, rightPanelOpen],
  );

  const handleCloseFileTab = useCallback((tabId: string) => {
    if (isAgentTabId(tabId)) {
      const remainingAgents = agentTabs.filter((tab) => agentTabId(tab.sessionId) !== tabId);
      setAgentTabs(remainingAgents);
      setActiveFileTabId((cur) => {
        if (cur !== tabId) return cur;
        return fileTabs.at(-1)?.id ?? lastAgentTabId(remainingAgents);
      });
      if (fileTabs.length === 0 && remainingAgents.length === 0) setRightPanelOpen(false);
      return;
    }
    setFileTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      if (next.length === 0 && agentTabs.length === 0) setRightPanelOpen(false);
      return next;
    });
    setActiveFileTabId((cur) => {
      if (cur !== tabId) return cur;
      const remaining = fileTabs.filter((t) => t.id !== tabId);
      return remaining.at(-1)?.id ?? lastAgentTabId(agentTabs);
    });
  }, [fileTabs, agentTabs, setRightPanelOpen]);

  const handleToggleSubagentTab = (sessionId: string, label: string, side?: boolean) => {
    if (openSubagentTabIds.has(sessionId)) {
      handleCloseFileTab(agentTabId(sessionId));
      return;
    }
    if (isMobile) setActiveTopPanel(null);
    handleOpenSubagentTab(sessionId, label, side);
  };

  // A side chat's first prompt names it: read the name when a run in an open tab starts or ends.
  const runningSideTabs = agentTabs.filter((tab) => tab.side && runningSessionIds.has(tab.sessionId)).map((tab) => tab.sessionId).join();
  useEffect(() => {
    if (runningSideTabs) setRefreshKey((key) => key + 1);
  }, [runningSideTabs, setRefreshKey]);

  // One session, one chat: opening a subagent or side chat in the main chat closes its tab.
  useEffect(() => {
    if (selectedSessionId && agentTabs.some((tab) => tab.sessionId === selectedSessionId)) handleCloseFileTab(agentTabId(selectedSessionId));
  }, [agentTabs, handleCloseFileTab, selectedSessionId]);

  return {
    panelTabs,
    activeFileTabId,
    setActiveFileTabId,
    // Subagent work tabs: like files, only the active one is mounted.
    activeFileTab: fileTabs.find((tab) => tab.id === activeFileTabId) ?? null,
    activeAgentTab: agentTabs.find((tab) => agentTabId(tab.sessionId) === activeFileTabId) ?? null,
    fileWorkspaceGeneration,
    sideTabOwnerRef,
    changeFileWorkspace,
    handleReorderTab,
    handleFileViewerStateChange,
    handleOpenFile,
    handleOpenLinkedFile,
    handleFileEntryMoved,
    handleFileEntryDeleted,
    handleOpenSubagentTab,
    openSubagentTabIds,
    handleToggleSubagentTab,
    handleCloseFileTab,
  };
}
