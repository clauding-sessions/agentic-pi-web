// What the sidebar and the file viewer put into the open composer: @-mentions of files and folders,
// a file's lines, and a session as a chip (#1716). On a phone the panels close so the composer shows.

import { useCallback, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import type { SessionInfo } from "@/lib/types";
import { buildAtMentionText, buildAtMentionsText, buildFileLineMentionText } from "@pi2web/shared/file-fuzzy";

export function useComposerInserts({
  chatInputRef,
  isMobile,
  setRightPanelOpen,
  setSidebarOpen,
}: {
  chatInputRef: RefObject<ChatInputHandle | null>;
  isMobile: boolean;
  setRightPanelOpen: Dispatch<SetStateAction<boolean>>;
  setSidebarOpen: Dispatch<SetStateAction<boolean>>;
}) {
  // Same @mention format as the chat input's @ autocomplete, so the agent's
  // read tool resolves it the same way (it strips the @ prefix).
  const handleAtMention = useCallback((relativePath: string, isDir: boolean) => {
    chatInputRef.current?.insertText(buildAtMentionText(relativePath, isDir));
    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
  }, [chatInputRef, isMobile, setRightPanelOpen, setSidebarOpen]);

  const handleAtMentions = useCallback((entries: Array<{ path: string; isDir: boolean }>) => {
    const mentions = buildAtMentionsText(entries);
    if (mentions) chatInputRef.current?.insertText(mentions);
    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
  }, [chatInputRef, isMobile, setRightPanelOpen, setSidebarOpen]);

  const handleFileLineMention = useCallback((relativePath: string, startLine: number, endLine: number) => {
    chatInputRef.current?.insertText(buildFileLineMentionText(relativePath, startLine, endLine));
    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
  }, [chatInputRef, isMobile, setRightPanelOpen, setSidebarOpen]);

  // The row menu's "Insert into chat": the session becomes a chip in the open
  // composer and its token is written when that message is sent (#1716).
  const handleInsertSessionReference = useCallback((session: SessionInfo) => {
    chatInputRef.current?.addSessionReference({
      id: session.id,
      title: session.name || session.firstMessage || session.id,
      cwd: session.cwd,
      modified: session.modified,
    });
    if (isMobile) setSidebarOpen(false);
  }, [chatInputRef, isMobile, setSidebarOpen]);

  return { handleAtMention, handleAtMentions, handleFileLineMention, handleInsertSessionReference };
}
