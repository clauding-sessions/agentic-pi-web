// A subagent or side chat in the main chat gets the Agents strip under the toolbar (#1658).
// It shows whenever the full switcher is closed, so the Agents button swaps the two there.
// On the main agent only while this browser has it locked (the strip's own padlock);
// otherwise the button opens and closes the switcher there as before.

import { useCallback, useMemo, useState, type RefObject } from "react";
import { loadAgentStripLocked, saveAgentStripLocked } from "@/lib/agents/agent-strip-lock";
import { getAgentStripMembers, type SessionFamily } from "@/lib/sessions/session-family";
import { focusIfLost } from "@/lib/layout/stacked-dialog";

export function useAgentStrip(
  activeSessionFamily: SessionFamily | null,
  selectedSessionId: string | undefined,
  agentsButtonRef: RefObject<HTMLButtonElement | null>,
) {
  const [agentStripLocked, setAgentStripLocked] = useState(loadAgentStripLocked);
  const agentStripMembers = useMemo(
    () => getAgentStripMembers(activeSessionFamily, selectedSessionId, agentStripLocked),
    [activeSessionFamily, selectedSessionId, agentStripLocked],
  );
  const handleToggleAgentStripLock = useCallback(() => {
    const next = !agentStripLocked;
    setAgentStripLocked(next);
    saveAgentStripLocked(next);
    // Unlocked on the main agent, the strip and its padlock leave the page.
    if (!next) requestAnimationFrame(() => focusIfLost(document, agentsButtonRef.current));
  }, [agentStripLocked, agentsButtonRef]);

  return { agentStripLocked, agentStripMembers, handleToggleAgentStripLock };
}
