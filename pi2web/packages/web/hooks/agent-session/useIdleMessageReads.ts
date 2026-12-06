// A message an extension posts while no run goes (`sendMessage({ display: true })` from a timer or
// a watcher): read from the session and appended after the loaded window (lib/agent-session/idle-message-read.ts).
import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { readSessionContext } from "@/lib/api/sessions";
import { createIdleMessageReads, entriesAfter } from "@/lib/agent-session/idle-message-read";
import { getSessionViewSnapshot, setSessionViewSnapshot } from "@/lib/agent-session/session-view-cache";
import type { AgentMessage } from "@/lib/types";
import type { SessionRuntime } from "./useSessionRuntime";
import type { SessionView } from "./useSessionView";

interface Options {
  runtime: SessionRuntime;
  view: Pick<SessionView, "messagesRef" | "entryIdsRef" | "activeLeafIdRef"> & {
    setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
    setEntryIds: Dispatch<SetStateAction<string[]>>;
  };
  loadSession: (sid: string) => Promise<unknown>;
  loadFlightsRef: RefObject<Map<string, Promise<unknown>>>;
}

export function useIdleMessageReads({ runtime, view, loadSession, loadFlightsRef }: Options) {
  const { sessionHookMountedRef, sessionIdRef, agentRunningRef, bashRunningRef } = runtime;
  const { messagesRef, entryIdsRef, activeLeafIdRef, setMessages, setEntryIds } = view;

  /**
   * A message an extension posted while idle: the branch's newest entries (a
   * tail read) appended after the loaded window, so the pages the reader loaded
   * above stay. A read that does not reach back to the window's last entry, or a
   * window holding messages no entry backs, takes the full read.
   */
  const idleMessageReadWanted = useCallback((sid: string) => (
    sessionHookMountedRef.current && sessionIdRef.current === sid && !agentRunningRef.current
  ), [agentRunningRef, sessionHookMountedRef, sessionIdRef]);
  // The leaf an append moved the view to. activeLeafId stays the last full
  // read's, as the tree the navigator finds it in does; /clone copies this one
  // while the view still ends with that append and no read moved the leaf.
  const appendedLeafRef = useRef<{ base: string | null; lastEntryId: string; leafId: string } | null>(null);
  // A `!` command's record a tail read found before the command's own read.
  const idleReadAfterBashRef = useRef<string | null>(null);
  const readIdleMessages = useCallback(async (sid: string) => {
    // `tail` counts user and assistant entries: 1 reads from the newest of them to the leaf.
    const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", tail: "1" });
    const { context, leafId } = await readSessionContext(sid, params);
    // A run started meanwhile shows its own messages, and its end reads them all.
    if (!idleMessageReadWanted(sid)) return;
    // The window as it is now: a read that landed meanwhile started after the
    // message, so nothing follows its last entry then.
    const anchor = entryIdsRef.current.at(-1);
    const anchorMessage = messagesRef.current.at(-1);
    const added = anchor !== undefined && messagesRef.current.length === entryIdsRef.current.length
      ? entriesAfter(anchor, { messages: context.messages, entryIds: context.entryIds ?? [] })
      : null;
    if (!added) {
      await loadSession(sid);
      return;
    }
    if (added.entryIds.length === 0) return;
    // A `!` command's record ahead of the command's own read would show beside its
    // pending card: that read shows it, and this one comes again after the command.
    if (bashRunningRef.current && added.messages.some((message) => message.role === "bashExecution")) {
      idleReadAfterBashRef.current = sid;
      return;
    }
    // The refs move with the state: a read landing before the render appends after these.
    entryIdsRef.current = [...entryIdsRef.current, ...added.entryIds];
    messagesRef.current = [...messagesRef.current, ...added.messages];
    setEntryIds((prev) => (prev.at(-1) === anchor ? [...prev, ...added.entryIds] : prev));
    setMessages((prev) => (prev.at(-1) === anchorMessage ? [...prev, ...added.messages] : prev));
    const lastEntryId = added.entryIds.at(-1);
    if (leafId && lastEntryId) appendedLeafRef.current = { base: activeLeafIdRef.current, lastEntryId, leafId };
    // The cached view covers them too, or the unmount drops it (snapshotCoversLoadedEntries()).
    // Its revision stays the old one, so coming back still reads the session.
    const snapshot = getSessionViewSnapshot(sid);
    if (snapshot) setSessionViewSnapshot({ ...snapshot, loadedEntryIds: [...snapshot.loadedEntryIds, ...added.entryIds] });
  }, [activeLeafIdRef, bashRunningRef, entryIdsRef, idleMessageReadWanted, loadSession, messagesRef, setEntryIds, setMessages]);
  const readIdleMessagesRef = useRef(readIdleMessages);
  readIdleMessagesRef.current = readIdleMessages;
  const idleMessageReadsRef = useRef<((sid: string) => void) | null>(null);
  idleMessageReadsRef.current ??= createIdleMessageReads({
    pendingReads: (sid) => [loadFlightsRef.current.get(sid), loadFlightsRef.current.get(`force:${sid}`)],
    read: (sid) => readIdleMessagesRef.current(sid),
    wanted: idleMessageReadWanted,
    onError: (error) => console.error("Failed to read a message sent while idle:", error),
  });

  return { appendedLeafRef, idleReadAfterBashRef, idleMessageReadsRef };
}
