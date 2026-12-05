// [agentic-fork] Unsaved changes ask before the editor is left (09-ui.md §2.3): a page change waits
// for Save, Discard or Cancel, and closing the tab gets the browser's own question.
import { useCallback, useEffect, useRef, useState } from "react";

type LeaveGuard = (() => boolean | Promise<boolean>) | null;

interface Options {
  dirty: boolean;
  save: () => Promise<boolean>;
  setLeaveGuard: (guard: LeaveGuard) => void;
}

export function useLeaveGuard({ dirty, save, setLeaveGuard }: Options) {
  const [pending, setPending] = useState<((proceed: boolean) => void) | null>(null);
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  useEffect(() => {
    setLeaveGuard(dirty ? () => new Promise<boolean>((resolve) => setPending(() => resolve)) : null);
    if (!dirty) return () => setLeaveGuard(null);
    const onUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      setLeaveGuard(null);
    };
  }, [dirty, setLeaveGuard]);

  /** Leave (Discard) or stay (Cancel). */
  const answer = useCallback((proceed: boolean) => {
    pending?.(proceed);
    setPending(null);
  }, [pending]);

  /** Save, and leave only when that worked. */
  const saveAndLeave = useCallback(() => {
    const resolve = pending;
    void saveRef.current().then((saved) => {
      resolve?.(saved);
      setPending(null);
    });
  }, [pending]);

  return { asking: pending !== null, answer, saveAndLeave };
}
