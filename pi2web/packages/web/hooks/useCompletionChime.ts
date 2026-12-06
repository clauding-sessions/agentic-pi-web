// The chat's sounds: the completion chime when a run of this session finishes the task (not when
// it was stopped, nor while its subagents still work), rung once across the pages showing the
// session (#1688), and one sound when an extension's dialog comes up with none on screen. A
// subagent's or side chat's tab makes no sound.
import { useCallback, useEffect, useRef } from "react";
import type { AgentEndInfo } from "@/lib/agent-session/agent-session-types";
import { claimDoneChime, DONE_CHIME_SAME_EVENT_MS } from "@/lib/browser/done-chime";

interface Options {
  /** The session makes sounds (not a subagent's or side chat's). */
  enabled: boolean;
  sessionId: string | undefined;
  soundEnabled: boolean;
  playDoneSound: () => void;
  onAgentEnd?: (end: AgentEndInfo) => void;
}

export function useCompletionChime({ enabled, sessionId, soundEnabled, playDoneSound, onAgentEnd }: Options) {
  const playRef = useRef(playDoneSound);
  playRef.current = playDoneSound;
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const handleAgentEnd = useCallback((end: AgentEndInfo) => {
    if (enabled && soundEnabledRef.current && !end.aborted && !end.subagentsActive) {
      // Another page showing this session got the same agent_end (#1688).
      const sid = end.sessionId ?? sessionId;
      if (!sid || claimDoneChime([sid], Date.now() - DONE_CHIME_SAME_EVENT_MS)) playRef.current();
    }
    onAgentEnd?.(end);
  }, [enabled, onAgentEnd, sessionId]);

  return { handleAgentEnd, play: useCallback(() => playRef.current(), []) };
}

/** One sound when a dialog appears with none on screen; one queued behind it surfaces quietly. */
export function useDialogChime(dialogOpen: boolean, enabled: boolean, play: () => void) {
  const shownRef = useRef(false);
  useEffect(() => {
    const surfaced = dialogOpen && !shownRef.current;
    shownRef.current = dialogOpen;
    if (enabled && surfaced) play();
  }, [enabled, dialogOpen, play]);
}
