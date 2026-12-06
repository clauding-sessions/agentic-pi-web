// Picking a model or reasoning level, and saving either as the default new sessions start with.
import { useCallback, type RefObject } from "react";
import type { ConcreteThinkingLevel, ThinkingLevelOption } from "@/lib/agent-session/agent-session-types";
import { asConcreteThinkingLevel } from "@/lib/agent-session/live-state";
import { readAgentStatus, sendAgentCommand } from "@/lib/api/agent";
import { saveDefaultModel } from "@/lib/api/models";
import type { NoticeType } from "@/lib/agent-session/notice-queue";
import type { SessionInfo } from "@/lib/types";
import type { ModelSelection } from "./useModelSelection";
import type { SessionRuntime } from "./useSessionRuntime";

interface Options {
  isNew: boolean;
  session: SessionInfo | null;
  newSessionCwd: string | null;
  runtime: SessionRuntime;
  models: ModelSelection;
  ensuringNewSessionRef: RefObject<Promise<string | null> | null>;
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean) => Promise<unknown>;
  loadModels: () => Promise<void>;
  addNotice: (notice: { message: string; type?: NoticeType }) => void;
}

export function useModelActions({ isNew, session, newSessionCwd, runtime, models, ensuringNewSessionRef, loadSession, loadModels, addNotice }: Options) {
  const { sessionIdRef, sessionHookMountedRef, agentRunningRef, bashRunningRef } = runtime;
  const {
    newSessionModelOverrideRef, thinkingLevelOverrideRef, thinkingLevelPinsRef, defaultThinkingLevelRef, modelSwitchPendingRef,
    setNewSessionModel, setPendingModel, setNewSessionDefaultThinkingLevel, currentModelOverride, setCurrentModelOverride,
    setModelSwitching, setLiveModel, syncLiveModel, setNewSessionDefaultModel, displayModel, setNewSessionThinkingLevel,
    setCurrentThinkingOverride, setLiveThinkingLevel, setSavedDefaultThinkingLevel, displayThinkingLevel,
  } = models;

  const handleModelChange = useCallback(async (provider: string, modelId: string) => {
    if (isNew) {
      const selectedModel = { provider, modelId };
      newSessionModelOverrideRef.current = selectedModel;
      setNewSessionModel(selectedModel);
      setPendingModel(selectedModel);
      if (thinkingLevelOverrideRef.current === null) {
        const pinned = thinkingLevelPinsRef.current[`${provider}/${modelId}`];
        setNewSessionDefaultThinkingLevel(
          asConcreteThinkingLevel(pinned) ?? defaultThinkingLevelRef.current,
        );
      }
      const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
      if (!sid) return;
      try {
        await sendAgentCommand(sid, { type: "set_model", provider, modelId });
      } catch (e) {
        console.error("Failed to set model:", e);
      }
      return;
    }
    const sid = sessionIdRef.current;
    if (!sid || modelSwitchPendingRef.current) return;
    const target = { provider, modelId };
    const previousOverride = currentModelOverride;
    modelSwitchPendingRef.current = true;
    setCurrentModelOverride(target);
    setModelSwitching(true);
    // A switch during a run applies from the run's next model request, as the
    // reasoning level does. Reading the file then would swap the run's messages
    // under the stream, so take the model and level from the live state; the
    // run's end reads the file.
    const midRun = agentRunningRef.current || bashRunningRef.current;
    const syncLiveState = async () => {
      const d = await readAgentStatus(sid).catch(() => null);
      if (d?.state && sessionHookMountedRef.current && sessionIdRef.current === sid) syncLiveModel(d.state);
    };
    try {
      const selected = await sendAgentCommand<{ provider: string; id: string }>(sid, { type: "set_model", provider, modelId });
      setLiveModel({ provider: selected.provider, modelId: selected.id });
      modelSwitchPendingRef.current = false;
      if (midRun) {
        setCurrentModelOverride(null);
        await syncLiveState();
      } else {
        // Pi persists model_change synchronously. Reload the canonical session so
        // the model, thinking level, and active leaf all advance together.
        await loadSession(sid);
      }
    } catch (e) {
      console.error("Failed to set model:", e);
      modelSwitchPendingRef.current = false;
      setCurrentModelOverride(previousOverride);
      addNotice({
        type: "error",
        message: `Failed to switch model: ${e instanceof Error ? e.message : String(e)}`,
      });
      // A failed response can still follow a server-side write (for example, a
      // dropped connection), so let the server settle the displayed model.
      if (midRun) await syncLiveState();
      else await loadSession(sid, false, true);
    } finally {
      modelSwitchPendingRef.current = false;
      setModelSwitching(false);
    }
  }, [
    addNotice, agentRunningRef, bashRunningRef, currentModelOverride, defaultThinkingLevelRef, ensuringNewSessionRef, isNew, loadSession,
    modelSwitchPendingRef, newSessionModelOverrideRef, sessionHookMountedRef, sessionIdRef, setCurrentModelOverride, setLiveModel, setModelSwitching,
    setNewSessionDefaultThinkingLevel, setNewSessionModel, setPendingModel, syncLiveModel, thinkingLevelOverrideRef, thinkingLevelPinsRef,
  ]);

  // Picking a model or reasoning level is session-scoped, as in the TUI. The
  // selectors' star is the explicit Ctrl+S equivalent: it saves the global
  // default new sessions start with and also selects it for this chat.
  const saveDefaultPreferences = useCallback(async (
    edit: { provider: string; modelId: string } | { thinkingLevel: ConcreteThinkingLevel },
  ) => {
    const cwd = newSessionCwd ?? session?.cwd;
    await saveDefaultModel(cwd, edit);
  }, [newSessionCwd, session?.cwd]);

  const reloadModelsQuietly = useCallback(() => {
    // The star already updated the marker; a failed refresh keeps the old list.
    loadModels().catch(() => {});
  }, [loadModels]);

  const handleSetDefaultModel = useCallback(async (provider: string, modelId: string) => {
    try {
      await saveDefaultPreferences({ provider, modelId });
    } catch (e) {
      addNotice({ type: "error", message: `Failed to save default model: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    addNotice({ type: "success", message: `Default model: ${provider}/${modelId}` });
    setNewSessionDefaultModel({ provider, modelId });
    if (displayModel?.provider !== provider || displayModel?.modelId !== modelId) {
      await handleModelChange(provider, modelId);
    }
    reloadModelsQuietly();
  }, [addNotice, displayModel, handleModelChange, reloadModelsQuietly, saveDefaultPreferences, setNewSessionDefaultModel]);

  const handleThinkingLevelChange = useCallback(async (level: ThinkingLevelOption) => {
    if (level === "auto") {
      thinkingLevelOverrideRef.current = null;
      setNewSessionThinkingLevel(null);
      setCurrentThinkingOverride(null);
      return;
    }
    if (isNew) {
      thinkingLevelOverrideRef.current = level;
      setNewSessionThinkingLevel(level);
    } else {
      setCurrentThinkingOverride(level);
    }
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "set_thinking_level", level });
      if (sessionHookMountedRef.current && sessionIdRef.current === sid) {
        setLiveThinkingLevel(level);
        setCurrentThinkingOverride(null);
      }
    } catch (e) {
      console.error("Failed to set thinking level:", e);
      setCurrentThinkingOverride(null);
    }
  }, [
    ensuringNewSessionRef, isNew, sessionHookMountedRef, sessionIdRef, setCurrentThinkingOverride, setLiveThinkingLevel, setNewSessionThinkingLevel,
    thinkingLevelOverrideRef,
  ]);

  const handleSetDefaultThinkingLevel = useCallback(async (level: ConcreteThinkingLevel) => {
    try {
      await saveDefaultPreferences({ thinkingLevel: level });
    } catch (e) {
      addNotice({ type: "error", message: `Failed to save default reasoning level: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    addNotice({ type: "success", message: `Default reasoning level: ${level}` });
    setSavedDefaultThinkingLevel(level);
    if (displayThinkingLevel !== level) await handleThinkingLevelChange(level);
    reloadModelsQuietly();
  }, [addNotice, displayThinkingLevel, handleThinkingLevelChange, reloadModelsQuietly, saveDefaultPreferences, setSavedDefaultThinkingLevel]);

  return { handleModelChange, handleSetDefaultModel, handleThinkingLevelChange, handleSetDefaultThinkingLevel };
}
