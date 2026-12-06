import { useCallback, useEffect, useRef, useState } from "react";
import { focusIfLost } from "@/lib/layout/stacked-dialog";

/**
 * Focus to settle once a change is on the page, after the control that had
 * it went away with that change (a toast's button, a delete confirmation's
 * Cancel, the folder picker). Only focus that fell to <body> moves
 * (focusIfLost): focus the user put elsewhere stays.
 */
export function useFocusAfterCommit(): (target: () => HTMLElement | null) => void {
  const focusAfterCommitRef = useRef<(() => HTMLElement | null) | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const focusAfterCommit = useCallback((target: () => HTMLElement | null) => {
    focusAfterCommitRef.current = target;
    setFocusRequest((count) => count + 1);
  }, []);
  useEffect(() => {
    const target = focusAfterCommitRef.current;
    focusAfterCommitRef.current = null;
    if (target) focusIfLost(document, target());
  }, [focusRequest]);
  return focusAfterCommit;
}

export type FocusAfterCommit = ReturnType<typeof useFocusAfterCommit>;
