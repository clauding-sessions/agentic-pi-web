// The session's tool loadout and system prompt, which the composer's tool picker and the
// System and Tools panels show.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sendAgentCommand } from "@/lib/api/agent";
import { getPreferredToolPreset } from "@/lib/tools/tool-preset-preference";
import { CONFIGURED_TOOL_PRESET, getPresetFromTools, type ToolEntry, type ToolPreset } from "@/lib/tools/tool-presets";
import type { SessionRuntime } from "./useSessionRuntime";

interface Options {
  runtime: SessionRuntime;
  isNew: boolean;
  existingSessionId: string | undefined;
  /** The page's own setter, when the page keeps the preset; else this hook keeps it. */
  setToolPreset?: (preset: ToolPreset) => void;
  onSystemPromptChange?: (prompt: string | null) => void;
  onSystemToolsChange?: (tools: ToolEntry[] | null) => void;
}

export function useSessionTools({ runtime, isNew, existingSessionId, setToolPreset: setPagePreset, onSystemPromptChange, onSystemToolsChange }: Options) {
  const { sessionHookMountedRef, sessionIdRef } = runtime;
  const [toolPreset, setToolPreset] = useState<ToolPreset>(CONFIGURED_TOOL_PRESET);
  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  // False while the session carries no tool selection of its own, so its loadout
  // follows settings.json defaultTools and the picker must say so rather than
  // labelling it with whichever preset the resolved tools happen to match.
  const sessionToolsPinnedRef = useRef(false);
  const setToolPresetState = setPagePreset ?? setToolPreset;

  useLayoutEffect(() => {
    if (!existingSessionId && (!isNew || sessionIdRef.current)) return;
    setToolPresetState(getPreferredToolPreset());
  }, [existingSessionId, isNew, sessionIdRef, setToolPresetState]);

  const loadTools = useCallback(async (sid: string) => {
    try {
      const tools = await sendAgentCommand<ToolEntry[]>(sid, { type: "get_tools" });
      if (!tools || !sessionHookMountedRef.current || sessionIdRef.current !== sid) return null;
      setToolPresetState(sessionToolsPinnedRef.current ? getPresetFromTools(tools) : CONFIGURED_TOOL_PRESET);
      onSystemToolsChange?.(tools);
      return tools;
    } catch (e) {
      console.error("Failed to load tools:", e);
      return null;
    }
  }, [onSystemToolsChange, sessionHookMountedRef, sessionIdRef, setToolPresetState]);

  useEffect(() => {
    onSystemPromptChange?.(systemPrompt);
  }, [systemPrompt, onSystemPromptChange]);

  return { toolPreset, setToolPresetState, sessionToolsPinnedRef, systemPrompt, setSystemPrompt, loadTools };
}
