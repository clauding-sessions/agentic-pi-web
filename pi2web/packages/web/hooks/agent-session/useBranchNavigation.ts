// Moving between the session's branches: pi's navigate_tree for an entry, and the branch the
// navigator shows, which waits while the session is busy as the server's leaf does.
import { useCallback, useEffect } from "react";
import { sendAgentCommand } from "@/lib/api/agent";
import { summarizeLeftBranch } from "@/lib/sessions/branch-summary-preference";
import type { SessionTreeNode } from "@/lib/types";
import type { SessionRuntime } from "./useSessionRuntime";

interface Options {
  runtime: SessionRuntime;
  tree: SessionTreeNode[] | undefined;
  activeLeafId: string | null;
  setActiveLeafId: (leafId: string | null) => void;
  agentRunning: boolean;
  bashRunning: boolean;
  isCompacting: boolean;
  loadSession: (sid: string) => Promise<unknown>;
  loadContext: (sid: string, leafId: string | null) => Promise<unknown>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean) => void;
}

export function useBranchNavigation({
  runtime, tree, activeLeafId, setActiveLeafId, agentRunning, bashRunning, isCompacting, loadSession, loadContext, onBranchDataChange,
}: Options) {
  const { sessionIdRef, agentRunningRef, bashRunningRef } = runtime;

  const handleNavigate = useCallback(async (entryId: string): Promise<boolean> => {
    if (bashRunningRef.current) return false;
    const sid = sessionIdRef.current;
    if (!sid) return false;
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean }>(sid, {
        type: "navigate_tree",
        targetId: entryId,
      });
      if (result?.cancelled || sessionIdRef.current !== sid) return false;
      await loadSession(sid);
      return sessionIdRef.current === sid;
    } catch (e) {
      console.error("Failed to navigate:", e);
      return false;
    }
  }, [bashRunningRef, loadSession, sessionIdRef]);

  const handleLeafChange = useCallback(async (leafId: string | null) => {
    // pi refuses navigate_tree mid-run: it moves the one leaf the running agent
    // appends to. Switching only the view would render the live run under
    // another branch, so the switch waits for the run like the server does.
    if (bashRunningRef.current || agentRunningRef.current || isCompacting) return;
    setActiveLeafId(leafId);
    const sid = sessionIdRef.current;
    if (!sid) return;
    await loadContext(sid, leafId);
    if (!leafId) return;
    if (!summarizeLeftBranch()) {
      sendAgentCommand(sid, { type: "navigate_tree", targetId: leafId }).catch(() => {});
      return;
    }
    // pi writes the summary as a new entry on the branch moved to: the session is read again once it is there.
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean }>(sid, { type: "navigate_tree", targetId: leafId, summarize: true });
      if (!result?.cancelled && sessionIdRef.current === sid) await loadSession(sid);
    } catch (e) {
      console.error("Failed to navigate:", e);
    }
  }, [agentRunningRef, bashRunningRef, isCompacting, loadContext, loadSession, sessionIdRef, setActiveLeafId]);

  const branchSwitchLocked = agentRunning || bashRunning || isCompacting;
  useEffect(() => {
    if (!onBranchDataChange) return;
    onBranchDataChange(tree ?? [], activeLeafId, handleLeafChange, branchSwitchLocked);
  }, [tree, activeLeafId, handleLeafChange, branchSwitchLocked, onBranchDataChange]);

  return { handleNavigate };
}
