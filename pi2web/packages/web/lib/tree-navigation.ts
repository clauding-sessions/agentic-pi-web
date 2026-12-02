// Moving pi's leaf inside a session (Edit from here, continuing another
// branch) is `navigate_tree`, which pi's RPC mode lacks: the server runs it
// through the bridge extension (T7.2, modules/chat/src/tree.ts).
export const TREE_NAVIGATION = true;

/** The page shows a branch other than the one pi continues (`piLeafId`), which it cannot switch to. */
export function showsOtherBranch(piLeafId: string | null | undefined, viewLeafId: string | null): boolean {
  return !TREE_NAVIGATION && Boolean(piLeafId) && Boolean(viewLeafId) && piLeafId !== viewLeafId;
}
