// The transcript a chat shows: the session as last read, the loaded window of messages with their
// entry ids, and the cursor for paging further up. Each value has a ref beside it that reads
// the latest one from callbacks and the unmount cleanup without re-subscribing them.
import { useMemo, useRef, useState } from "react";
import type { SessionData } from "@/lib/api/sessions";
import { messageRenderKeys } from "@/lib/transcript/message-keys";
import type { AgentMessage } from "@/lib/types";

export function useSessionView(isNew: boolean) {
  const [data, setData] = useState<SessionData | null>(null);
  const [loading, setLoading] = useState(!isNew);
  const [error, setError] = useState<string | null>(null);
  const [activeLeafId, setActiveLeafId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [entryIds, setEntryIds] = useState<string[]>([]);
  // Entry ids that took over a run's message keys when the file was read again (lib/transcript/message-keys.ts).
  const [messageKeyAliases, setMessageKeyAliases] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Entry ids of user messages sent during the run, for their "New session" only (withLiveUserEntryId()).
  const [liveUserEntryIds, setLiveUserEntryIds] = useState<ReadonlyMap<AgentMessage, string>>(() => new Map());
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [hasEarlierMessages, setHasEarlierMessages] = useState(false);
  const [earlierTurnCount, setEarlierTurnCount] = useState(0);

  // Latest settled view state, readable from the unmount cleanup without
  // re-subscribing it. Assigned every render.
  const dataRef = useRef<SessionData | null>(null);
  const messagesRef = useRef<AgentMessage[]>([]);
  const entryIdsRef = useRef<string[]>([]);
  const activeLeafIdRef = useRef<string | null>(null);
  const historyCursorRef = useRef<string | null>(null);
  const hasEarlierMessagesRef = useRef(false);
  const earlierTurnCountRef = useRef(0);
  dataRef.current = data;
  messagesRef.current = messages;
  entryIdsRef.current = entryIds;
  activeLeafIdRef.current = activeLeafId;
  historyCursorRef.current = historyCursor;
  hasEarlierMessagesRef.current = hasEarlierMessages;
  earlierTurnCountRef.current = earlierTurnCount;

  const messageKeys = useMemo(
    () => messageRenderKeys(entryIds, messages.length, messageKeyAliases),
    [entryIds, messages.length, messageKeyAliases],
  );

  return {
    data, setData, loading, setLoading, error, setError, activeLeafId, setActiveLeafId,
    messages, setMessages, entryIds, setEntryIds, messageKeys, setMessageKeyAliases, liveUserEntryIds, setLiveUserEntryIds,
    historyCursor, setHistoryCursor, hasEarlierMessages, setHasEarlierMessages, earlierTurnCount, setEarlierTurnCount,
    dataRef, messagesRef, entryIdsRef, activeLeafIdRef, historyCursorRef, hasEarlierMessagesRef, earlierTurnCountRef,
  };
}

export type SessionView = ReturnType<typeof useSessionView>;
