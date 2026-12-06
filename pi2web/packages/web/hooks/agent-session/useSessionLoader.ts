// Reading the session: the whole view (with the live state when asked), shared by concurrent
// callers, kept in the page's view cache; and a leaf's context, a page further up or another branch.
import { useCallback, useRef, type RefObject } from "react";
import { asConcreteThinkingLevel, normalizeQueuedMessages } from "@/lib/agent-session/live-state";
import type { ReadContext } from "@/lib/agent-session/unconfirmed-send";
import type { AgentEventConnection } from "@/lib/agent-session/agent-event-connection";
import type { AgentStateResponse } from "@/lib/api/agent";
import { readSession, readSessionContext, readSessionState } from "@/lib/api/sessions";
import type { ExtensionStatusItem, ExtensionWidgetItem } from "@/lib/extensions/extension-ui-types";
import { carryMessageKeys } from "@/lib/transcript/message-keys";
import type { SessionSandboxChoice } from "@/lib/settings/sandbox";
import {
  deleteSessionViewSnapshot,
  getSessionViewSnapshot,
  setSessionViewSnapshot,
} from "@/lib/agent-session/session-view-cache";
import { CONFIGURED_TOOL_PRESET, getPresetFromToolNames, type ToolPreset } from "@/lib/tools/tool-presets";
import type { ModelSelection } from "./useModelSelection";
import type { RunState } from "./useRunState";
import type { SessionRuntime } from "./useSessionRuntime";
import type { SessionView } from "./useSessionView";

interface Options {
  runtime: SessionRuntime;
  view: SessionView;
  run: Pick<RunState, "setPendingBash" | "deferredBashReadSeqRef" | "setQueuedMessages" | "setAutoCompactionEnabled">;
  models: Pick<ModelSelection, "setCurrentModelOverride" | "setCurrentThinkingOverride" | "setLiveThinkingLevel" | "modelSwitchPendingRef" | "syncLiveModel">;
  usage: {
    contextUsageRequestIdRef: RefObject<number>;
    applyLiveUsage: (state: AgentStateResponse | undefined, sid: string, runId: number, requestId: number) => void;
  };
  tools: {
    sessionToolsPinnedRef: RefObject<boolean>;
    setToolPresetState: (preset: ToolPreset) => void;
    setSystemPrompt: (prompt: string | null) => void;
  };
  extensionUi: {
    setExtensionStatuses: (statuses: ExtensionStatusItem[]) => void;
    setExtensionWidgets: (widgets: ExtensionWidgetItem[]) => void;
  };
  applyStoredSandbox: (sid: string, stored: SessionSandboxChoice | undefined) => void;
  eventConnection: AgentEventConnection;
}

export function useSessionLoader({ runtime, view, run, models, usage, tools, extensionUi, applyStoredSandbox, eventConnection }: Options) {
  const { sessionIdRef, sessionHookMountedRef, agentRunningRef, promptRunIdRef } = runtime;
  const {
    setData, setLoading, setError, setActiveLeafId, setMessages, setEntryIds, setMessageKeyAliases, setLiveUserEntryIds,
    setHistoryCursor, setHasEarlierMessages, setEarlierTurnCount,
    messagesRef, entryIdsRef, historyCursorRef, hasEarlierMessagesRef, earlierTurnCountRef,
  } = view;
  const { setPendingBash, deferredBashReadSeqRef, setQueuedMessages, setAutoCompactionEnabled } = run;
  const { setCurrentModelOverride, setCurrentThinkingOverride, setLiveThinkingLevel, modelSwitchPendingRef, syncLiveModel } = models;
  const { contextUsageRequestIdRef, applyLiveUsage } = usage;
  const { sessionToolsPinnedRef, setToolPresetState, setSystemPrompt } = tools;
  const { setExtensionStatuses, setExtensionWidgets } = extensionUi;
  // In-flight session reads, keyed by session id (or force:<id> for fresh reads).
  const loadFlightsRef = useRef(new Map<string, Promise<unknown>>());
  // The context the newest session read found, and the order its request
  // started in: only a read started after the run settled can settle it.
  const sessionReadSeqRef = useRef(0);
  const lastReadContextRef = useRef<ReadContext | null>(null);

  const loadSession = useCallback(async (sid: string, showLoading = false, includeState = false, options?: { force?: boolean }) => {
    // Single-flight: concurrent reads for the same session (mount + SSE settle +
    // reconcile) share one request unless the caller forces a fresh read.
    const flightKey = options?.force ? `force:${sid}` : sid;
    const inflight = options?.force ? undefined : loadFlightsRef.current.get(flightKey);
    if (inflight) return await inflight;
    const flight = (async (): Promise<unknown> => {
      let messagesLoaded = false;
      const readSeq = ++sessionReadSeqRef.current;
      // pi writes a `!` result held during a run before the run settles: a read
      // started once the run is over has it, and the card that showed it goes.
      const afterRun = !agentRunningRef.current;
      try {
        if (showLoading) setLoading(true);
        const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", tree: "summary" });
        if (options?.force) params.set("force", "1");
        const d = await readSession(sid, params);
        if (d === null) {
          if (showLoading) {
            setData(null);
            setActiveLeafId(null);
            setMessages([]);
            setEntryIds([]);
            setHistoryCursor(null);
            setHasEarlierMessages(false);
            setEarlierTurnCount(0);
            setError(null);
          }
          deleteSessionViewSnapshot(sid);
          return null;
        }
        if (sessionIdRef.current !== sid) return null;
        if ((lastReadContextRef.current?.seq ?? 0) < readSeq) {
          lastReadContextRef.current = { sid, seq: readSeq, messages: d.context.messages, entryIds: d.context.entryIds ?? [] };
        }
        // Freshness check: when the disk snapshot is unchanged (same opaque
        // revision), keep any history the user already paged in instead of
        // collapsing back to the fresh 50-entry window. The state hooks then
        // only need the server's tree/leaf/stats — never a history reset.
        const cached = getSessionViewSnapshot(sid);
        const unchangedRevision = d.snapshotRevision
          && cached?.revision === d.snapshotRevision
          && cached.entryIds.length >= (d.context.entryIds ?? []).length
          ? d.snapshotRevision
          : null;
        const revisionUnchanged = unchangedRevision !== null;
        const persistedMessages = revisionUnchanged ? messagesRef.current : d.context.messages;
        setData(revisionUnchanged
          ? {
              ...d,
              context: {
                ...d.context,
                messages: messagesRef.current,
                entryIds: entryIdsRef.current,
                oldestEntryId: historyCursorRef.current,
                hasMore: hasEarlierMessagesRef.current,
                turnsBefore: earlierTurnCountRef.current,
              },
            }
          : d);
        setActiveLeafId(d.leafId);
        if (unchangedRevision !== null) {
          // Refresh the cached snapshot with the newest leaf/tree/stats while
          // preserving the wider loaded window.
          setSessionViewSnapshot({
            sessionId: sid,
            revision: unchangedRevision,
            messages: messagesRef.current,
            entryIds: entryIdsRef.current,
            leafId: d.leafId,
            oldestEntryId: historyCursorRef.current,
            hasMore: hasEarlierMessagesRef.current,
            turnsBefore: earlierTurnCountRef.current,
            summaryTree: d.treeFormat === "summary" ? d.tree : cached?.summaryTree,
            thinkingLevel: d.context.thinkingLevel,
            model: d.context.model,
            stats: d.stats,
            totalActiveMs: d.totalActiveMs,
            loadedEntryIds: entryIdsRef.current,
          });
        } else {
          const previous = { messages: messagesRef.current, entryIds: entryIdsRef.current };
          const next = { messages: persistedMessages, entryIds: d.context.entryIds ?? [] };
          setMessageKeyAliases((aliases) => carryMessageKeys({ ...previous, aliases }, next));
          // The read has their entry ids in `entryIds`.
          setLiveUserEntryIds(new Map());
          setMessages(next.messages);
          setEntryIds(next.entryIds);
          setHistoryCursor(d.context.oldestEntryId);
          setHasEarlierMessages(d.context.hasMore);
          setEarlierTurnCount(d.context.turnsBefore ?? 0);
        }
        // Tool-preset state is independent of the view cache: it must be applied
        // on every read, cached window or not (#700).
        sessionToolsPinnedRef.current = d.toolNames !== undefined;
        setToolPresetState(d.toolNames !== undefined ? getPresetFromToolNames(d.toolNames) : CONFIGURED_TOOL_PRESET);
        applyStoredSandbox(sid, d.sandbox);
        setCurrentModelOverride((current) => modelSwitchPendingRef.current ? current : null);
        setCurrentThinkingOverride(null);
        setError(null);
        if (!revisionUnchanged && d.treeFormat === "summary" && d.snapshotRevision) {
          setSessionViewSnapshot({
            sessionId: sid,
            revision: d.snapshotRevision,
            messages: d.context.messages,
            entryIds: d.context.entryIds ?? [],
            leafId: d.leafId,
            oldestEntryId: d.context.oldestEntryId,
            hasMore: d.context.hasMore,
            turnsBefore: d.context.turnsBefore ?? 0,
            summaryTree: d.tree,
            thinkingLevel: d.context.thinkingLevel,
            model: d.context.model,
            stats: d.stats,
            totalActiveMs: d.totalActiveMs,
            loadedEntryIds: d.context.entryIds ?? [],
          });
        }
        if (d.wrapperRebuilt) {
          eventConnection.close("rebuilt");
          eventConnection.maintain(sid);
        }
        if (!includeState && d.context.thinkingLevel && d.context.thinkingLevel !== "off") {
          setLiveThinkingLevel(asConcreteThinkingLevel(d.context.thinkingLevel));
        }

        messagesLoaded = true;
        if (afterRun && readSeq > deferredBashReadSeqRef.current) setPendingBash((pending) => (pending?.result ? null : pending));
        if (showLoading) setLoading(false);
        if (!includeState) return null;

        try {
          const runId = promptRunIdRef.current;
          const usageRequestId = ++contextUsageRequestIdRef.current;
          const agentState = await readSessionState(sid);
          if (sessionIdRef.current !== sid) return null;

          const liveState = agentState.state;
          syncLiveModel(liveState);
          if (liveState) {
            applyLiveUsage(liveState, sid, runId, usageRequestId);
            if (liveState.systemPrompt !== undefined) setSystemPrompt(liveState.systemPrompt ?? null);
            if (liveState.extensionStatuses !== undefined) setExtensionStatuses(liveState.extensionStatuses ?? []);
            if (liveState.extensionWidgets !== undefined) setExtensionWidgets(liveState.extensionWidgets ?? []);
            if (liveState.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(liveState.queuedMessages));
            if (liveState.autoCompactionEnabled !== undefined) setAutoCompactionEnabled(liveState.autoCompactionEnabled ?? true);
          } else if (!agentState.running) {
            setQueuedMessages({ steering: [], followUp: [] });
          }
          return agentState;
        } catch (e) {
          console.error("Failed to load agent state:", e);
          return null;
        }
      } catch (e) {
        setError(String(e));
        return "error";
      } finally {
        if (showLoading && !messagesLoaded) setLoading(false);
      }
    })();
    loadFlightsRef.current.set(flightKey, flight);
    flight.finally(() => {
      if (loadFlightsRef.current.get(flightKey) === flight) loadFlightsRef.current.delete(flightKey);
    });
    return await flight;
  }, [
    agentRunningRef, applyLiveUsage, applyStoredSandbox, contextUsageRequestIdRef, deferredBashReadSeqRef, earlierTurnCountRef, entryIdsRef, eventConnection,
    hasEarlierMessagesRef, historyCursorRef, messagesRef, modelSwitchPendingRef, promptRunIdRef, sessionIdRef, sessionToolsPinnedRef,
    setActiveLeafId, setAutoCompactionEnabled, setCurrentModelOverride, setCurrentThinkingOverride, setData, setEarlierTurnCount, setEntryIds, setError,
    setExtensionStatuses, setExtensionWidgets, setHasEarlierMessages, setHistoryCursor, setLiveThinkingLevel, setLiveUserEntryIds, setLoading,
    setMessageKeyAliases, setMessages, setPendingBash, setQueuedMessages, setSystemPrompt, setToolPresetState, syncLiveModel,
  ]);

  const loadContext = useCallback(async (sid: string, leafId: string | null, before?: string | null, options?: { tail?: number; signal?: AbortSignal }) => {
    try {
      const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1" });
      if (leafId) params.set("leafId", leafId);
      // Page upward: ask the server for the `tail` ancestors preceding `before`,
      // then prepend them. Omitting `before` fetches the most-recent `tail`.
      if (before) params.set("before", before);
      if (options?.tail) params.set("tail", String(options.tail));
      const d = await readSessionContext(sid, params, options?.signal);
      if (sessionIdRef.current !== sid || options?.signal?.aborted || !sessionHookMountedRef.current) return;
      setHistoryCursor(d.context.oldestEntryId);
      setHasEarlierMessages(d.context.hasMore);
      setEarlierTurnCount(d.context.turnsBefore ?? 0);
      setData((prev) => {
        if (!prev || prev.sessionId !== sid) return prev;
        const context = before ? {
          ...prev.context,
          messages: [...d.context.messages, ...prev.context.messages],
          entryIds: [...d.context.entryIds, ...prev.context.entryIds],
          oldestEntryId: d.context.oldestEntryId,
          hasMore: d.context.hasMore,
          turnsBefore: d.context.turnsBefore,
        } : d.context;
        return { ...prev, context };
      });
      if (before) {
        // Older page: prepend so scroll position stays anchored.
        setMessages((prev) => [...d.context.messages, ...prev]);
        setEntryIds((prev) => [...d.context.entryIds, ...prev]);
        // Record the paged-in ids in the cached view so the unmount check
        // (`snapshotCoversLoadedEntries`) keeps the wider window instead of
        // dropping the snapshot.
        const addedEntryIds = d.context.entryIds ?? [];
        const snapshot = getSessionViewSnapshot(sid);
        if (snapshot && addedEntryIds.length > 0) {
          setSessionViewSnapshot({
            ...snapshot,
            loadedEntryIds: [...addedEntryIds, ...snapshot.loadedEntryIds],
          });
        }
      } else {
        setMessages(d.context.messages);
        setEntryIds(d.context.entryIds ?? []);
      }
      return d.context;
    } catch (e) {
      if (!options?.signal?.aborted) console.error("Failed to load context:", e);
    }
  }, [sessionHookMountedRef, sessionIdRef, setData, setEarlierTurnCount, setEntryIds, setHasEarlierMessages, setHistoryCursor, setMessages]);

  return { loadSession, loadContext, loadFlightsRef, sessionReadSeqRef, lastReadContextRef };
}
