// Moving pi's leaf inside a session (Edit from here, continuing another branch)
// needs `navigate_tree`, which pi's RPC mode lacks; the bridge brings it in
// T7.2, which turns this on. Until then another branch can be shown and forked
// from, but pi continues the branch it is on.
export const TREE_NAVIGATION = false;

/** The page shows a branch other than the one pi continues (`piLeafId`), which it cannot switch to. */
export function showsOtherBranch(piLeafId: string | null | undefined, viewLeafId: string | null): boolean {
  return !TREE_NAVIGATION && Boolean(piLeafId) && Boolean(viewLeafId) && piLeafId !== viewLeafId;
}
