// Editing a past message only prefills the composer; the branch moves when it is sent,
// so cancelling or reloading never hides the rest of the conversation.
import { useCallback, useState, type RefObject } from "react";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import { getDraft, holdStoredDraft } from "@/lib/chat-input/draft-store";
import type { UserMessage } from "@/lib/types";

// Session id -> user entry being edited. ChatWindow remounts per session, so a
// pending edit lives here as long as that session's in-memory draft does.
const pendingHistoryEdits = new Map<string, string>();
// The target lives only in this page, so its draft text is never stored: after
// a reload the rewritten message would join the branch instead of forking it.
const historyEditDraftHolds = new Map<string, () => void>();

function setPendingHistoryEdit(sessionId: string, entryId: string | null): void {
  if (entryId) {
    pendingHistoryEdits.set(sessionId, entryId);
    if (!historyEditDraftHolds.has(sessionId)) historyEditDraftHolds.set(sessionId, holdStoredDraft(sessionId));
    return;
  }
  pendingHistoryEdits.delete(sessionId);
  historyEditDraftHolds.get(sessionId)?.();
  historyEditDraftHolds.delete(sessionId);
}

export function useHistoryEdit(sessionId: string | undefined, chatInputRef: RefObject<ChatInputHandle | null> | undefined) {
  const [editEntryId, setEditEntryId] = useState(() => {
    const sid = sessionId;
    if (sid && !getDraft(sid)) setPendingHistoryEdit(sid, null);
    return (sid && pendingHistoryEdits.get(sid)) || null;
  });
  const setEdit = useCallback((entryId: string | null) => {
    if (!sessionId) return;
    setPendingHistoryEdit(sessionId, entryId);
    setEditEntryId(entryId);
  }, [sessionId]);
  const handleEditContent = useCallback((message: UserMessage, entryId: string) => {
    if (!sessionId) return;
    chatInputRef?.current?.replaceMessage(message);
    setEdit(entryId);
  }, [chatInputRef, sessionId, setEdit]);
  const cancelEdit = useCallback(() => setEdit(null), [setEdit]);

  return { editEntryId, setEdit, handleEditContent, cancelEdit };
}
