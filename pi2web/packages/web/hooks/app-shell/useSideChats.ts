// Side chats (ADR 0007) as the page opens and closes them: a tab of their parent's panel, never the
// main chat of a search pick; `/side` and the switcher's New side chat; Delete; and an extension
// that ended a session's runtime.

import { useCallback, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { createSideChat, deleteSideChat } from "@/lib/api/side-chat";
import { clearDraft } from "@/lib/chat-input/draft-store";
import { agentTabId } from "@/lib/files/file-tab-state";
import type { Translate } from "@/lib/i18n/types";
import { sideChatHit } from "@/lib/sessions/session-search-hit";
import { appendSideTab, sideTabsKey } from "@/lib/layout/side-tab-state";
import type { TopPanel } from "@/lib/layout/top-panel";
import type { SessionInfo } from "@/lib/types";
import { withoutKey } from "@pi2web/shared/record-keys";

export interface SideChatsOptions {
  isMobile: boolean;
  translate: Translate;
  sessionCatalog: SessionInfo[];
  setSessionCatalog: Dispatch<SetStateAction<SessionInfo[]>>;
  selectedSessionRef: RefObject<SessionInfo | null>;
  setRefreshKey: Dispatch<SetStateAction<number>>;
  setActiveTopPanel: Dispatch<SetStateAction<TopPanel | null>>;
  sideTabOwnerRef: RefObject<string | null>;
  handleOpenSubagentTab: (sessionId: string, label: string, side?: boolean) => void;
  handleCloseFileTab: (tabId: string) => void;
  handleSelectSession: (session: SessionInfo) => void;
  handleSessionDeleted: (sessionId: string) => void;
}

export function useSideChats({
  isMobile,
  translate,
  sessionCatalog,
  setSessionCatalog,
  selectedSessionRef,
  setRefreshKey,
  setActiveTopPanel,
  sideTabOwnerRef,
  handleOpenSubagentTab,
  handleCloseFileTab,
  handleSelectSession,
  handleSessionDeleted,
}: SideChatsOptions) {
  // `/side <prompt>`: the text that seeds the side chat's composer, until its panel consumes it.
  const [sideChatPrompts, setSideChatPrompts] = useState<Record<string, string>>({});
  const consumeSideChatPrompt = useCallback((sessionId: string) => {
    setSideChatPrompts((prev) => (sessionId in prev ? withoutKey(prev, sessionId) : prev));
  }, []);

  // A side chat's tab belongs to its parent's panel: opened here while the main
  // chat shows that family, else saved with the parent, where the panel tabs'
  // restore finds it as the parent arrives. False when it waits there.
  const openSideChatTab = useCallback((session: SessionInfo, label: string) => {
    const parentId = session.relation?.kind === "side" ? session.relation.parentSessionId : null;
    if (!parentId || parentId === sideTabOwnerRef.current) {
      handleOpenSubagentTab(session.id, label, true);
      return true;
    }
    try {
      const key = sideTabsKey(parentId);
      window.sessionStorage.setItem(key, appendSideTab(window.sessionStorage.getItem(key), session.id, label));
    } catch { /* storage is optional */ }
    return false;
  }, [handleOpenSubagentTab, sideTabOwnerRef]);

  // A search hit in a side chat never picks it as the main chat (ADR 0007): its
  // parent opens with the side chat's tab, as the Agents switcher's tab button
  // shows it.
  const handleSelectSideChat = useCallback((session: SessionInfo) => {
    const target = sideChatHit(session, sessionCatalog, translate("agentSwitcher.sideChat"));
    const parent = target ? sessionCatalog.find((item) => item.id === target.parentSessionId) : undefined;
    // The search can read a list newer than this page's, which the running poll
    // brings up to date: until then a parent it lacks cannot be opened.
    if (!target || !parent) return;
    // The side chat is listed at once: a tab restore keeps only listed sessions.
    setSessionCatalog((prev) => (prev.some((item) => item.id === session.id) ? prev : [session, ...prev]));
    if (!openSideChatTab(session, target.label)) handleSelectSession(parent);
  }, [handleSelectSession, openSideChatTab, sessionCatalog, setSessionCatalog, translate]);

  // `/side` landed (hooks/useAgentSession): open the forked chat's tab, seed
  // its composer when the command carried a prompt, and refresh the list so
  // the family's badge folds the new member in. A fork that landed after the
  // main chat moved on leaves its tab with its own session.
  const handleSideSession = useCallback((session: SessionInfo, prompt: string | null) => {
    if (prompt) setSideChatPrompts((prev) => ({ ...prev, [session.id]: prompt }));
    setSessionCatalog((prev) => [session, ...prev.filter((item) => item.id !== session.id)]);
    openSideChatTab(session, translate("agentSwitcher.sideChat"));
    setRefreshKey((key) => key + 1);
  }, [openSideChatTab, setRefreshKey, setSessionCatalog, translate]);

  // The switcher's New side chat, on the main agent's row, whichever family member the main chat shows.
  const handleNewSideChat = useCallback(async (rootSessionId: string) => {
    const result = await createSideChat(rootSessionId, translate);
    if ("error" in result) return result.error;
    if (isMobile) setActiveTopPanel(null);
    handleSideSession(result.session, null);
    return null;
  }, [handleSideSession, isMobile, setActiveTopPanel, translate]);

  // An extension's ctx.shutdown() ended the session's runtime, as pi quits: leave it the
  // way a deleted session is left (the refreshed list shows whether its file remains).
  const handleSessionEnded = useCallback((sessionId: string) => {
    handleSessionDeleted(sessionId);
    handleCloseFileTab(agentTabId(sessionId));
  }, [handleSessionDeleted, handleCloseFileTab]);

  // The Agents switcher's Delete on a side chat: its tab goes with it, and the
  // main chat showing it goes back to the parent, as the Main agent row does
  // (`handleSessionDeleted` would leave the family for a fresh composer).
  const handleDeleteSideChat = useCallback(async (sessionId: string, root: SessionInfo): Promise<string | null> => {
    const result = await deleteSideChat(sessionId);
    if (result) return result.error;
    clearDraft(sessionId);
    handleCloseFileTab(agentTabId(sessionId));
    if (selectedSessionRef.current?.id === sessionId) {
      handleSelectSession(root);
      setRefreshKey((key) => key + 1);
    } else {
      handleSessionDeleted(sessionId);
    }
    return null;
  }, [handleCloseFileTab, handleSelectSession, handleSessionDeleted, selectedSessionRef, setRefreshKey]);

  return {
    sideChatPrompts,
    consumeSideChatPrompt,
    handleSelectSideChat,
    handleSideSession,
    handleNewSideChat,
    handleSessionEnded,
    handleDeleteSideChat,
  };
}
