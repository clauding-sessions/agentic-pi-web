// Pins, archive, project order and reads: pi-web's own state, kept on the
// server for every window (hooks/useSessionUiState.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionUiStateRequest } from "@pi2web/shared/ui-state";
import { useI18n } from "@/hooks/useI18n";
import { useSessionUiState } from "@/hooks/useSessionUiState";
import type { ShowToast } from "./useSidebarToasts";

export function useSidebarUiState(showToast: ShowToast) {
  const { t } = useI18n();
  const {
    state: uiState,
    loaded: uiStateLoaded,
    synced: uiStateSynced,
    error: uiStateError,
    apply: applyUiStateRequest,
    snapshot: snapshotUiState,
    noteRevision: noteUiRevision,
  } = useSessionUiState();

  // Pin and archive changes apply at once and are saved in the background; a
  // refused save rolls back (useSessionUiState) and says why in a toast.
  const [uiWriteFailures, setUiWriteFailures] = useState(0);
  const shownUiWriteFailuresRef = useRef(0);
  const applyUiState = useCallback(async (request: SessionUiStateRequest) => {
    const ok = await applyUiStateRequest(request);
    if (!ok) setUiWriteFailures((count) => count + 1);
    return ok;
  }, [applyUiStateRequest]);
  useEffect(() => {
    if (uiWriteFailures === shownUiWriteFailuresRef.current) return;
    shownUiWriteFailuresRef.current = uiWriteFailures;
    showToast(t("sidebar.uiStateFailed", { error: uiStateError ?? "" }));
  }, [uiWriteFailures, uiStateError, showToast, t]);

  return { uiState, uiStateLoaded, uiStateSynced, applyUiStateRequest, applyUiState, snapshotUiState, noteUiRevision };
}

export type SidebarUiState = ReturnType<typeof useSidebarUiState>;
