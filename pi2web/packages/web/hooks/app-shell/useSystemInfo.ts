// The top bar's System and Tools panels: the open chat reports its system prompt, its tools and
// how to load them (ChatWindow); opening either panel loads them once at a time.

import { useCallback, useRef, useState } from "react";
import type { ToolEntry } from "@/lib/tools/tool-presets";
import type { TopPanel } from "@/lib/layout/top-panel";

export function useSystemInfo(
  activeTopPanel: TopPanel | null,
  toggleTopPanel: (panel: TopPanel, keepMobileToolbarOpen?: boolean) => void,
) {
  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [systemTools, setSystemTools] = useState<ToolEntry[] | null>(null);
  const [systemInfoLoading, setSystemInfoLoading] = useState(false);
  const systemInfoLoaderRef = useRef<(() => Promise<void>) | null>(null);
  const systemInfoLoadIdRef = useRef(0);

  const handleSystemPromptChange = useCallback((prompt: string | null) => {
    setSystemPrompt(prompt);
    setSystemInfoLoading(false);
  }, []);

  const handleSystemInfoLoaderChange = useCallback((loader: (() => Promise<void>) | null) => {
    systemInfoLoadIdRef.current += 1;
    systemInfoLoaderRef.current = loader;
    setSystemInfoLoading(false);
  }, []);

  const handleSystemInfoToggle = useCallback((
    panel: "system" | "tools",
    keepMobileToolbarOpen = false,
  ) => {
    const opening = activeTopPanel !== panel;
    toggleTopPanel(panel, keepMobileToolbarOpen);
    if (!opening || systemInfoLoading) return;

    const load = systemInfoLoaderRef.current;
    if (!load) return;
    const loadId = ++systemInfoLoadIdRef.current;
    setSystemInfoLoading(true);
    void load().catch((error) => {
      console.error("Failed to load system information:", error);
    }).finally(() => {
      if (systemInfoLoadIdRef.current === loadId) {
        setSystemInfoLoading(false);
      }
    });
  }, [activeTopPanel, systemInfoLoading, toggleTopPanel]);

  // Another chat takes the main view: what the last one reported goes.
  const resetSystemInfo = useCallback(() => {
    setSystemPrompt(null);
    setSystemTools(null);
    setSystemInfoLoading(false);
  }, []);

  return {
    systemPrompt,
    systemTools,
    systemInfoLoading,
    handleSystemPromptChange,
    handleSystemToolsChange: setSystemTools,
    handleSystemInfoLoaderChange,
    handleSystemInfoToggle,
    resetSystemInfo,
  };
}
