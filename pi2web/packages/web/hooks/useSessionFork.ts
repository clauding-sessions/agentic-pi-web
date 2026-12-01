"use client";

import { useCallback, useState, type RefObject } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import { rekeyDraft, setDraft, type ChatDraft } from "@/lib/draft-store";
import { forkFailureMessage } from "@/lib/sidebar-actions";
import type { TranslationParams } from "@/lib/i18n/types";
import type { SessionInfo } from "@/lib/types";

interface ForkOptions {
  sessionIdRef: RefObject<string | null>;
  bashRunningRef: RefObject<boolean>;
  chatInputRef?: RefObject<{ rekeyDraft(previousKey: string, nextKey: string): void } | null>;
  addNotice: (notice: { message: string; type?: "info" | "success" | "warning" | "error" }) => void;
  translate: (key: string, params?: TranslationParams) => string;
  onSessionForked?: (newSessionId: string, session?: SessionInfo) => void;
}

/**
 * Fork from a message (pi's RPC fork, which moves the session's pi to the
 * copy) and pi's Fork of a session whose folder is gone into another folder.
 */
export function useSessionFork({ sessionIdRef, bashRunningRef, chatInputRef, addNotice, translate, onSessionForked }: ForkOptions) {
  const [forkingEntryId, setForkingEntryId] = useState<string | null>(null);

  /** `draft` is what the new session's composer starts with: the forked message, as pi's /fork leaves it in the editor. */
  const handleFork = useCallback(async (entryId: string, draft?: ChatDraft) => {
    if (bashRunningRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    setForkingEntryId(entryId);
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
        type: "fork",
        entryId,
      });
      const { cancelled, newSessionId } = result ?? {};
      if (!cancelled && newSessionId) {
        if (draft) setDraft(newSessionId, draft);
        onSessionForked?.(newSessionId);
      }
    } catch (e) {
      console.error("Fork failed:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setForkingEntryId(null);
    }
  }, [addNotice, bashRunningRef, onSessionForked, sessionIdRef]);

  /**
   * pi's Fork for a session whose folder is gone: the whole session copied
   * into `cwd`, a folder that exists (POST /api/sessions/[id]/fork
   * `{ cwd }`), then opened. The draft goes along, as the refused prompt was
   * given back to it. Resolves to an error to show, or null.
   */
  const forkIntoCwd = useCallback(async (cwd: string): Promise<string | null> => {
    const sid = sessionIdRef.current;
    if (!sid) return translate("sidebar.forkNotFound");
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/fork`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const data = await res.json().catch(() => ({})) as { sessionId?: string; session?: SessionInfo; code?: string; error?: string };
      if (!res.ok || !data.sessionId || !data.session) {
        const { key, params } = forkFailureMessage(data.code, data.error ?? `HTTP ${res.status}`);
        return translate(key, params);
      }
      const input = chatInputRef?.current;
      if (input) input.rekeyDraft(sid, data.sessionId);
      else rekeyDraft(sid, data.sessionId);
      onSessionForked?.(data.sessionId, data.session);
      return null;
    } catch (e) {
      return translate("sidebar.forkFailed", { error: e instanceof Error ? e.message : String(e) });
    }
  }, [chatInputRef, onSessionForked, sessionIdRef, translate]);

  return { forkingEntryId, setForkingEntryId, handleFork, forkIntoCwd };
}
