// A fresh composer's session: started on demand (ensure_session), promoted to a sidebar row with
// its first prompt, its draft rekeyed to the session's id; and a submission given back to the
// composer's draft, wherever that draft now lives.
import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import { sendAgentCommand, startNewSession, type AgentStateResponse } from "@/lib/api/agent";
import { rekeyDraft, restoreDraftSubmission } from "@/lib/chat-input/draft-store";
import type { SessionSandboxChoice } from "@/lib/settings/sandbox";
import { getToolNamesForPreset, type ToolEntry, type ToolPreset } from "@/lib/tools/tool-presets";
import type { SessionInfo } from "@/lib/types";
import type { ModelSelection } from "./useModelSelection";
import type { SessionRuntime } from "./useSessionRuntime";

interface Options {
  runtime: SessionRuntime;
  isNew: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  chatInputRef?: RefObject<ChatInputHandle | null>;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string) => void;
  onSystemInfoLoaderChange?: (loader: (() => Promise<void>) | null) => void;
  models: Pick<ModelSelection, "newSessionModelOverrideRef" | "thinkingLevelOverrideRef" | "setPendingModel" | "applyNewSessionStartState" | "syncLiveModel">;
  tools: {
    toolPreset: ToolPreset;
    sessionToolsPinnedRef: RefObject<boolean>;
    loadTools: (sid: string) => Promise<ToolEntry[] | null>;
    setSystemPrompt: (prompt: string | null) => void;
  };
  newSessionSandbox: () => SessionSandboxChoice | undefined;
}

export function useNewSession({
  runtime, isNew, newSessionCwd, newSessionDraftKey, chatInputRef, onSessionCreated, onSystemInfoLoaderChange, models, tools, newSessionSandbox,
}: Options) {
  const { sessionIdRef, sessionHookMountedRef } = runtime;
  const { newSessionModelOverrideRef, thinkingLevelOverrideRef, setPendingModel, applyNewSessionStartState, syncLiveModel } = models;
  const { toolPreset, sessionToolsPinnedRef, loadTools, setSystemPrompt } = tools;
  const ensuringNewSessionRef = useRef<Promise<string | null> | null>(null);
  const newSessionPromotedRef = useRef(false);
  const draftKeyAliasesRef = useRef(new Map<string, string>());

  const resolveComposerDraftKey = useCallback((key: string | undefined) => {
    if (!key) return undefined;
    let resolved = key;
    const visited = new Set<string>();
    while (!visited.has(resolved)) {
      visited.add(resolved);
      const next = draftKeyAliasesRef.current.get(resolved);
      if (!next) break;
      resolved = next;
    }
    return resolved;
  }, []);

  const restoreSubmission = useCallback((
    text: string,
    images: Array<{ data: string; mimeType: string }> | undefined,
    targetDraftKey: string | undefined,
  ) => {
    const draftImages = images?.map(({ data, mimeType }) => ({ data, mimeType }));
    const destinationDraftKey = resolveComposerDraftKey(targetDraftKey);
    if (
      !sessionHookMountedRef.current
      && !newSessionPromotedRef.current
      && targetDraftKey === newSessionDraftKey
    ) return;
    const input = chatInputRef?.current;
    if (input) {
      input.restoreSubmission(text, draftImages, destinationDraftKey);
    } else if (destinationDraftKey) {
      restoreDraftSubmission(destinationDraftKey, text, draftImages);
    }
  }, [chatInputRef, newSessionDraftKey, resolveComposerDraftKey, sessionHookMountedRef]);

  const promoteNewSession = useCallback((messageCount = 0, firstMessage = "(no messages)") => {
    const sid = sessionIdRef.current;
    if (!isNew || !newSessionCwd || !sid || newSessionPromotedRef.current) return;
    newSessionPromotedRef.current = true;
    const provisionalDraftKey = newSessionDraftKey;
    if (!provisionalDraftKey) return;
    if (provisionalDraftKey !== sid) {
      draftKeyAliasesRef.current.set(provisionalDraftKey, sid);
      const input = chatInputRef?.current;
      if (input) input.rekeyDraft(provisionalDraftKey, sid);
      else rekeyDraft(provisionalDraftKey, sid);
    }
    onSessionCreated?.({
      id: sid,
      path: "",
      cwd: newSessionCwd,
      name: undefined,
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
      messageCount,
      firstMessage,
      transient: true,
    }, provisionalDraftKey);
  }, [chatInputRef, isNew, newSessionCwd, newSessionDraftKey, onSessionCreated, sessionIdRef]);

  const ensureNewSession = useCallback(async () => {
    if (sessionIdRef.current) return sessionIdRef.current;
    if (!isNew || !newSessionCwd) return sessionIdRef.current;
    if (ensuringNewSessionRef.current) return ensuringNewSessionRef.current;

    const promise = (async () => {
      // Only send explicit user overrides. The server resolves the current
      // enabledModels scope atomically with AgentSession construction.
      const selectedModel = newSessionModelOverrideRef.current;
      const selectedThinkingLevel = thinkingLevelOverrideRef.current;
      if (selectedModel) setPendingModel(selectedModel);
      // Undefined means the user never overrode the loadout: omit the field entirely
      // so pi resolves settings.json defaultTools instead of being pinned to ours (#700).
      const toolNames = getToolNamesForPreset(toolPreset);
      sessionToolsPinnedRef.current = toolNames !== undefined;
      const sandboxChoice = newSessionSandbox();
      const result = await startNewSession({
        cwd: newSessionCwd,
        type: "ensure_session",
        ...(toolNames !== undefined ? { toolNames } : {}),
        ...(sandboxChoice ? { sandbox: sandboxChoice } : {}),
        ...(selectedModel ? { provider: selectedModel.provider, modelId: selectedModel.modelId } : {}),
        ...(selectedThinkingLevel ? { thinkingLevel: selectedThinkingLevel } : {}),
      });
      const realId = result.sessionId;
      sessionIdRef.current = realId;
      applyNewSessionStartState(result, selectedModel, selectedThinkingLevel);
      return realId;
    })();

    ensuringNewSessionRef.current = promise;
    try {
      return await promise;
    } finally {
      ensuringNewSessionRef.current = null;
    }
  }, [applyNewSessionStartState, isNew, newSessionCwd, newSessionModelOverrideRef, newSessionSandbox, sessionIdRef, sessionToolsPinnedRef, setPendingModel, thinkingLevelOverrideRef, toolPreset]);

  // Opening the System or Tools panel may initialize an otherwise dormant
  // session. This is deliberately a non-prompt command: it creates no message
  // or model run, but lets users inspect the exact prompt before sending one.
  const loadSystemInfo = useCallback(async () => {
    const sid = sessionIdRef.current ?? await ensureNewSession();
    if (!sid) return;

    const [state] = await Promise.all([
      sendAgentCommand<AgentStateResponse>(sid, { type: "get_state" }),
      loadTools(sid),
    ]);
    if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return;
    syncLiveModel(state);
    setSystemPrompt(state.systemPrompt ?? "");
  }, [ensureNewSession, loadTools, sessionHookMountedRef, sessionIdRef, setSystemPrompt, syncLiveModel]);

  useEffect(() => {
    onSystemInfoLoaderChange?.(loadSystemInfo);
    return () => onSystemInfoLoaderChange?.(null);
  }, [loadSystemInfo, onSystemInfoLoaderChange]);

  return { ensuringNewSessionRef, newSessionPromotedRef, restoreSubmission, promoteNewSession, ensureNewSession };
}
