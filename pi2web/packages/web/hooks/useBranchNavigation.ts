// The open chat's session tree for the top bar's branch navigator. ChatWindow reports the tree, the active leaf,
// whether switching is locked and how to switch (`handleBranchDataChange`); the navigator switches through
// `handleBranchLeafChange`. Another chat starts with none until its ChatWindow reports.

import { useCallback, useRef, useState } from "react";
import type { SessionTreeNode } from "@/lib/types";
import { hasSessionBranches } from "@/lib/sessions/branch-tree";

export function useBranchNavigation() {
  const [branchTree, setBranchTree] = useState<SessionTreeNode[]>([]);
  const [branchActiveLeafId, setBranchActiveLeafId] = useState<string | null>(null);
  const [branchSwitchLocked, setBranchSwitchLocked] = useState(false);
  const branchLeafChangeFnRef = useRef<((leafId: string | null) => void) | null>(null);
  const sessionHasBranches = hasSessionBranches(branchTree);

  const handleBranchDataChange = useCallback((tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean) => {
    setBranchTree(tree);
    setBranchActiveLeafId(activeLeafId);
    setBranchSwitchLocked(locked);
    branchLeafChangeFnRef.current = onLeafChange;
  }, []);

  const handleBranchLeafChange = useCallback((leafId: string | null) => {
    branchLeafChangeFnRef.current?.(leafId);
  }, []);

  const clearBranches = useCallback(() => {
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setBranchSwitchLocked(false);
    branchLeafChangeFnRef.current = null;
  }, []);

  return {
    branchTree,
    branchActiveLeafId,
    branchSwitchLocked,
    sessionHasBranches,
    handleBranchDataChange,
    handleBranchLeafChange,
    clearBranches,
  };
}
