// The Debug panel's reader of this page's stream and lease, registered with the page.
import { useCallback, useEffect, type RefObject } from "react";
import type { DebugClientSession, DebugEventConnectionSnapshot } from "@/lib/debug/debug-types";
import { peekPageId } from "@/lib/debug/page-debug";
import { HIDDEN_PAGE_GRACE_MS } from "@/hooks/usePageHidden";
import type { AgentEventStream } from "./useAgentEventStream";
import type { SessionRuntime } from "./useSessionRuntime";
import { SESSION_LEASE_RENEW_INTERVAL_MS, type SessionLease } from "./useSessionLease";

interface Options {
  runtime: SessionRuntime;
  stream: Pick<AgentEventStream, "eventConnection" | "wantsEventStream" | "eventStreamReleasedRef" | "eventStreamGraceDueAtRef">;
  lease: SessionLease;
  isCompactingRef: RefObject<boolean>;
  extensionUiCountRef: RefObject<number>;
  onDebugSnapshotReaderChange?: (reader: (() => DebugClientSession) | null) => void;
}

export function useDebugSnapshotReader({ runtime, stream, lease: leaseRefs, isCompactingRef, extensionUiCountRef, onDebugSnapshotReaderChange }: Options) {
  const { sessionIdRef, sessionPropIdRef, sessionHookMountedRef, agentRunningRef, bashRunningRef } = runtime;
  const { eventConnection, wantsEventStream, eventStreamReleasedRef, eventStreamGraceDueAtRef } = stream;
  const { leaseDebugRef, releaseDebugRef, reattachDebugRef, hiddenReleaseDueAtRef } = leaseRefs;

  // The debug panel's view of this page's stream and lease, read on its own
  // clock. Refs and plain copies only: it requests, opens, arms and renders nothing.
  const readDebugSnapshot = useCallback((): DebugClientSession => {
    let connection: DebugEventConnectionSnapshot | null;
    try {
      // A connection built before a hot reload may lack snapshot().
      connection = eventConnection.snapshot?.() ?? null;
    } catch {
      connection = null;
    }
    const sid = sessionIdRef.current;
    const lease = leaseDebugRef.current;
    const reattached = reattachDebugRef.current;
    return {
      pageId: peekPageId(),
      sessionId: sid,
      selectedSessionId: sessionPropIdRef.current,
      mounted: sessionHookMountedRef.current,
      wantsStream: sid !== null && wantsEventStream(sid),
      connection,
      released: { active: eventStreamReleasedRef.current, ...releaseDebugRef.current },
      reattached: { ...reattached },
      hiddenReleaseDueAt: hiddenReleaseDueAtRef.current,
      hiddenGraceMs: HIDDEN_PAGE_GRACE_MS,
      graceDueAt: eventStreamGraceDueAtRef.current,
      run: {
        agentRunning: agentRunningRef.current,
        bashRunning: bashRunningRef.current,
        compacting: isCompactingRef.current,
        dialogs: extensionUiCountRef.current,
      },
      lease: {
        renewIntervalMs: SESSION_LEASE_RENEW_INTERVAL_MS,
        renewStartedAt: lease.renewStartedAt,
        inFlightSince: lease.inFlightSince,
        requests: lease.requests,
        unanswered: lease.unanswered,
        errors: lease.errors,
        last: lease.last && { ...lease.last, reply: lease.last.reply && { ...lease.last.reply } },
      },
    };
  }, [
    agentRunningRef, bashRunningRef, eventConnection, eventStreamGraceDueAtRef, eventStreamReleasedRef, extensionUiCountRef, hiddenReleaseDueAtRef,
    isCompactingRef, leaseDebugRef, reattachDebugRef, releaseDebugRef, sessionHookMountedRef, sessionIdRef, sessionPropIdRef, wantsEventStream,
  ]);

  useEffect(() => {
    onDebugSnapshotReaderChange?.(readDebugSnapshot);
    return () => onDebugSnapshotReaderChange?.(null);
  }, [readDebugSnapshot, onDebugSnapshotReaderChange]);
}
