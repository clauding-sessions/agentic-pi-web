// The composer's tool picker: a preset pins the session's tools, or retracts its pin so the
// loadout follows settings.json again. The server may rebuild the session to apply it.
import { useCallback, type RefObject } from "react";
import { sendAgentCommand, type AgentStateResponse } from "@/lib/api/agent";
import type { DebugStreamCloseReason } from "@/lib/debug/debug-types";
import { setPreferredToolPreset } from "@/lib/tools/tool-preset-preference";
import { getToolNamesForPreset, type ToolPreset } from "@/lib/tools/tool-presets";
import type { ExtensionUi } from "./useExtensionUi";
import type { SessionRuntime } from "./useSessionRuntime";

interface Options {
  runtime: SessionRuntime;
  ensuringNewSessionRef: RefObject<Promise<string | null> | null>;
  tools: {
    setToolPresetState: (preset: ToolPreset) => void;
    sessionToolsPinnedRef: RefObject<boolean>;
    setSystemPrompt: (prompt: string | null) => void;
    loadTools: (sid: string) => Promise<unknown>;
  };
  stream: {
    cancelEventStreamGrace: () => void;
    closeEvents: (reason?: DebugStreamCloseReason) => void;
    maintainEventsConnected: (sid: string) => void;
  };
  extensionUi: Pick<ExtensionUi, "setExtensionDialogs" | "setExtensionCustomUis" | "setExtensionStatuses" | "setExtensionWidgets">;
  clearSlashCommands: () => void;
  syncLiveModel: (state?: AgentStateResponse) => void;
}

export function useToolPresetChange({ runtime, ensuringNewSessionRef, tools, stream, extensionUi, clearSlashCommands, syncLiveModel }: Options) {
  const { sessionIdRef, sessionPropIdRef, sessionHookMountedRef } = runtime;
  const { setToolPresetState, sessionToolsPinnedRef, setSystemPrompt, loadTools } = tools;
  const { cancelEventStreamGrace, closeEvents, maintainEventsConnected } = stream;
  const { setExtensionDialogs, setExtensionCustomUis, setExtensionStatuses, setExtensionWidgets } = extensionUi;

  const handleToolPresetChange = useCallback(async (preset: ToolPreset) => {
    const toolNames = getToolNamesForPreset(preset);
    setPreferredToolPreset(preset);
    setToolPresetState(preset);
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid) {
      sessionToolsPinnedRef.current = toolNames !== undefined;
      return;
    }
    try {
      // Omitting toolNames retracts the session's pin so it follows the configured
      // defaults again; the server rebuilds the session to resolve them.
      const result = await sendAgentCommand<{ sessionId?: string; recreated?: boolean }>(sid, {
        type: "set_tools",
        ...(toolNames !== undefined ? { toolNames } : {}),
      });
      sessionToolsPinnedRef.current = toolNames !== undefined;
      const activeSessionId = result?.sessionId ?? sid;
      if (activeSessionId !== sid || result?.recreated) {
        cancelEventStreamGrace();
        closeEvents("set_tools");
        // The old wrapper cancels its pending extension UI only after its stream has
        // closed, so those close events never arrive; drop the requests here instead
        // of leaving them queued in front of the new wrapper's.
        setExtensionDialogs([]);
        setExtensionCustomUis([]);
        sessionIdRef.current = activeSessionId;
        if (result?.recreated && sessionPropIdRef.current === activeSessionId) {
          maintainEventsConnected(activeSessionId);
        }
      }
      clearSlashCommands();
      setExtensionStatuses([]);
      setExtensionWidgets([]);
      const [state] = await Promise.all([
        sendAgentCommand<AgentStateResponse>(activeSessionId, { type: "get_state" }),
        loadTools(activeSessionId),
      ]);
      if (sessionHookMountedRef.current && sessionIdRef.current === activeSessionId) {
        setSystemPrompt(state.systemPrompt ?? "");
        syncLiveModel(state);
      }
    } catch (e) {
      console.error("Failed to set tools:", e);
    }
  }, [
    cancelEventStreamGrace, clearSlashCommands, closeEvents, ensuringNewSessionRef, loadTools, maintainEventsConnected, sessionHookMountedRef, sessionIdRef,
    sessionPropIdRef, sessionToolsPinnedRef, setExtensionCustomUis, setExtensionDialogs, setExtensionStatuses, setExtensionWidgets, setSystemPrompt,
    setToolPresetState, syncLiveModel,
  ]);

  return handleToolPresetChange;
}
