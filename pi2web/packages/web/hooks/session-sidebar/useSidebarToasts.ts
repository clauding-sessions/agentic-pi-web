// The sidebar's two toasts: the sessions' (an archive's Undo, a fork, a
// failed save) at the bottom of the sidebar, and the file explorer's at the
// bottom of the files. One id counter for both.
import { useCallback, useRef, useState } from "react";
import type { FileExplorerToast } from "@/lib/files/file-explorer";
import type { SidebarToastAction, SidebarToastData } from "@/lib/session-sidebar/sidebar-toast";

export function useSidebarToasts() {
  const [toast, setToast] = useState<SidebarToastData | null>(null);
  const toastIdRef = useRef(0);
  const showToast = useCallback((message: string, actions: SidebarToastAction[] = [], tail?: string) => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, message, ...(tail ? { tail } : {}), actions });
  }, []);
  const dismissToast = useCallback(() => setToast(null), []);
  // The file explorer's notices (a move's Undo, an upload's result): the same
  // toast, at the bottom of the files rather than the sessions. A question
  // (Replace or Skip) waits for its answer: later notices queue behind it
  // instead of replacing it, which would drop its upload unanswered.
  const [fileToast, setFileToast] = useState<SidebarToastData | null>(null);
  const fileQuestionShownRef = useRef(false);
  const fileToastQueueRef = useRef<FileExplorerToast[]>([]);
  const putFileToast = useCallback((next: FileExplorerToast | null) => {
    fileQuestionShownRef.current = next?.question === true;
    if (!next) {
      setFileToast(null);
      return;
    }
    toastIdRef.current += 1;
    const sticky = next.sticky || next.question;
    setFileToast({ id: toastIdRef.current, message: next.message, actions: next.actions ?? [], ...(sticky ? { sticky: true } : {}) });
  }, []);
  const showFileToast = useCallback((next: FileExplorerToast) => {
    if (fileQuestionShownRef.current) fileToastQueueRef.current.push(next);
    else putFileToast(next);
  }, [putFileToast]);
  const dismissFileToast = useCallback(() => {
    putFileToast(fileToastQueueRef.current.shift() ?? null);
  }, [putFileToast]);
  return { toast, showToast, dismissToast, fileToast, showFileToast, dismissFileToast };
}

export type SidebarToasts = ReturnType<typeof useSidebarToasts>;
export type ShowToast = SidebarToasts["showToast"];
