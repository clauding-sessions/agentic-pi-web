// Settings › MCP: saving the Code mode choice, mode and inline budget through PUT /api/tools/settings. The three share
// one save state, so each waits for and is waited for by the same writes.

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { CodemodeMode, McpCodemodePreference } from "@pi2web/shared/mcp-api-types";
import { saveMcpCodemodeInlineBudget, saveMcpCodemodeMode, saveMcpCodemodePreference } from "@/lib/api/mcp-codemode";
import { withMcpCodemodeInlineBudget, withMcpCodemodeMode, withMcpCodemodePreference } from "@/lib/mcp-settings/codemode";
import type { McpCodemodeSaveState, McpConfigLoad } from "@/lib/mcp-settings/view-state";

export function useMcpCodemodeSave(setLoad: Dispatch<SetStateAction<McpConfigLoad>>, refresh: () => Promise<void>) {
  const [codemodeSave, setCodemodeSave] = useState<McpCodemodeSaveState>({ saving: false, error: null });
  const saveControllerRef = useRef<AbortController | null>(null);

  // The switch is disabled while a save or a server change runs, so only one write is ever on its way.
  const saveCodemode = useCallback(async (preference: McpCodemodePreference) => {
    const controller = new AbortController();
    saveControllerRef.current = controller;
    setCodemodeSave({ saving: true, error: null, target: "preference" });
    const result = await saveMcpCodemodePreference(preference, undefined, controller.signal);
    // Closed meanwhile: nothing is left to update.
    if (saveControllerRef.current !== controller) return;
    saveControllerRef.current = null;
    setCodemodeSave({ saving: false, error: result.ok ? null : result.error, target: "preference" });
    if (result.ok) {
      setLoad((current) => current.state === "loaded"
        ? { ...current, data: withMcpCodemodePreference(current.data, result.preference) }
        : current);
    }
    // Read back what is stored: a save that timed out may still land, and one
    // refused because the file no longer parses should show that file's error.
    void refresh();
  }, [refresh, setLoad]);

  // The mode and the budget share the choice's save state, so each waits for and is waited for by the same writes.
  const saveCodemodeMode = useCallback(async (mode: CodemodeMode) => {
    const controller = new AbortController();
    saveControllerRef.current = controller;
    setCodemodeSave({ saving: true, error: null, target: "mode" });
    const result = await saveMcpCodemodeMode(mode, undefined, controller.signal);
    if (saveControllerRef.current !== controller) return;
    saveControllerRef.current = null;
    setCodemodeSave({ saving: false, error: result.ok ? null : result.error, target: "mode" });
    if (result.ok) {
      setLoad((current) => current.state === "loaded"
        ? { ...current, data: withMcpCodemodeMode(current.data, result.mode) }
        : current);
    }
    void refresh();
  }, [refresh, setLoad]);

  const saveCodemodeInlineBudget = useCallback(async (budget: number | null) => {
    const controller = new AbortController();
    saveControllerRef.current = controller;
    setCodemodeSave({ saving: true, error: null, target: "inlineBudget" });
    const result = await saveMcpCodemodeInlineBudget(budget, undefined, controller.signal);
    if (saveControllerRef.current !== controller) return;
    saveControllerRef.current = null;
    setCodemodeSave({ saving: false, error: result.ok ? null : result.error, target: "inlineBudget" });
    if (result.ok) {
      setLoad((current) => current.state === "loaded"
        ? { ...current, data: withMcpCodemodeInlineBudget(current.data, result.inlineBudget) }
        : current);
    }
    void refresh();
  }, [refresh, setLoad]);

  useEffect(() => () => {
    saveControllerRef.current?.abort();
    saveControllerRef.current = null;
  }, []);

  return { codemodeSave, saveCodemode, saveCodemodeMode, saveCodemodeInlineBudget };
}
