// When the file tree (and the open file's Git state) reads the disk again: on demand, when a run
// ends, and while a run writes (#1144): at most once a second, after any tool but the read-only ones.

import { useCallback, useEffect, useRef, useState } from "react";
import { PRESET_READ_ONLY } from "@/lib/tools/tool-presets";

// pi's built-in tools that never change a file; any other tool may (#1144).
const READ_ONLY_TOOL_NAMES = new Set(PRESET_READ_ONLY);
const TOOL_END_REFRESH_MS = 1000;

export function useExplorerRefresh() {
  const [explorerRefreshKey, setExplorerRefreshKey] = useState(0);
  const handleExplorerRefresh = useCallback(() => {
    setExplorerRefreshKey((k) => k + 1);
  }, []);

  const toolEndRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleToolEnd = useCallback((toolName: string) => {
    if (READ_ONLY_TOOL_NAMES.has(toolName) || toolEndRefreshTimerRef.current) return;
    toolEndRefreshTimerRef.current = setTimeout(() => {
      toolEndRefreshTimerRef.current = null;
      setExplorerRefreshKey((k) => k + 1);
    }, TOOL_END_REFRESH_MS);
  }, []);
  useEffect(() => () => {
    if (toolEndRefreshTimerRef.current) clearTimeout(toolEndRefreshTimerRef.current);
  }, []);

  return { explorerRefreshKey, handleExplorerRefresh, handleToolEnd };
}
