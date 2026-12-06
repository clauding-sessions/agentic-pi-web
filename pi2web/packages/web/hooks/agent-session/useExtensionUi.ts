// What extensions ask of the page through `ctx.ui`: dialogs and custom views (queued, the head of
// each on screen), notices, statuses, widgets, the title and the composer's text; and the answers.
import { useCallback, useRef, useState, type RefObject } from "react";
import { stripAnsi } from "@pi2web/shared/ansi";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import { sendAgentCommand, type AgentStateResponse } from "@/lib/api/agent";
import {
  enqueueExtensionUiRequest,
  isBlockingExtensionUiRequest,
  removeExtensionUiRequest,
  upsertExtensionUiRequest,
} from "@/lib/extensions/extension-ui-queue";
import type { BlockingExtensionUiRequest, ExtensionStatusItem, ExtensionUiRequest, ExtensionWidgetItem } from "@/lib/extensions/extension-ui-types";
import { updateExtensionWidgets } from "@/lib/extensions/extension-widgets";
import type { NoticeType } from "@/lib/agent-session/notice-queue";
import { createShownNotices } from "@/lib/agent-session/startup-issues";
import type { ModelSelection } from "./useModelSelection";
import type { SessionRuntime } from "./useSessionRuntime";

export type ExtensionUiDialogRequest = Extract<ExtensionUiRequest, { method: "select" | "confirm" | "input" | "editor" }>;
export type ExtensionUiCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;

// A session's startup issues come with every stream it opens (lib/rpc-manager.ts): this page
// shows each once, through reconnects and returns to the session.
const isFirstNoticeShowing = createShownNotices();

interface Options {
  runtime: SessionRuntime;
  models: Pick<ModelSelection, "newSessionModelOverrideRef" | "thinkingLevelOverrideRef" | "applyNewSessionStartState">;
  setSystemPrompt: (prompt: string | null) => void;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType }) => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  chatInputRef?: RefObject<ChatInputHandle | null>;
}

export function useExtensionUi({ runtime, models, setSystemPrompt, addNotice, onAttentionNeeded, chatInputRef }: Options) {
  const { sessionIdRef, sessionPropIdRef, sessionHookMountedRef } = runtime;
  const { newSessionModelOverrideRef, thinkingLevelOverrideRef, applyNewSessionStartState } = models;
  const [extensionDialogs, setExtensionDialogs] = useState<ExtensionUiDialogRequest[]>([]);
  const [extensionCustomUis, setExtensionCustomUis] = useState<ExtensionUiCustomRequest[]>([]);
  const [extensionStatuses, setExtensionStatuses] = useState<ExtensionStatusItem[]>([]);
  const [extensionWidgets, setExtensionWidgets] = useState<ExtensionWidgetItem[]>([]);
  const extensionUiCountRef = useRef(0);
  extensionUiCountRef.current = extensionDialogs.length + extensionCustomUis.length;

  const respondToExtensionUi = useCallback(async (
    request: ExtensionUiDialogRequest,
    response: { value: string } | { confirmed: boolean } | { cancelled: true },
  ) => {
    const sid = sessionIdRef.current;
    setExtensionDialogs((queue) => removeExtensionUiRequest(queue, request.id));
    if (!sid) return;
    try {
      await sendAgentCommand(sid, {
        type: "extension_ui_response",
        id: request.id,
        ...response,
      });
    } catch (e) {
      console.error("Failed to send extension UI response:", e);
      return;
    }
    // A fresh composer heard its model from /api/agent/new, which may have answered while a
    // session_start handler waited on this dialog (#1678); the handler may pick the model next.
    // get_state answers once session_start has finished (or waits on another dialog).
    if (sessionPropIdRef.current !== null) return;
    const selectedModel = newSessionModelOverrideRef.current;
    const selectedThinkingLevel = thinkingLevelOverrideRef.current;
    try {
      const state = await sendAgentCommand<AgentStateResponse>(sid, { type: "get_state" });
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || sessionPropIdRef.current !== null) return;
      applyNewSessionStartState({
        model: state.model ? { provider: state.model.provider, modelId: state.model.id } : null,
        thinkingLevel: state.thinkingLevel,
      }, selectedModel, selectedThinkingLevel);
      // Extensions may have changed the prompt the System panel shows as session_start went on.
      if (state.systemPrompt !== undefined) setSystemPrompt(state.systemPrompt);
    } catch {
      // The composer keeps the model it shows; the first run's state corrects it.
    }
  }, [applyNewSessionStartState, newSessionModelOverrideRef, sessionHookMountedRef, sessionIdRef, sessionPropIdRef, setSystemPrompt, thinkingLevelOverrideRef]);

  const sendExtensionCustomInput = useCallback(async (request: ExtensionUiCustomRequest, data: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, {
        type: "extension_ui_input",
        id: request.id,
        data,
      });
    } catch (e) {
      console.error("Failed to send extension custom UI input:", e);
    }
  }, [sessionIdRef]);

  const handleExtensionUiRequest = useCallback((request: ExtensionUiRequest) => {
    if (isBlockingExtensionUiRequest(request)) onAttentionNeeded?.(request);

    switch (request.method) {
      case "select":
      case "confirm":
      case "input":
      case "editor":
        setExtensionDialogs((queue) => enqueueExtensionUiRequest(queue, request));
        break;
      case "notify": {
        if (request.id && !isFirstNoticeShowing(request.id)) break;
        addNotice({
          id: request.id,
          message: stripAnsi(request.message),
          type: request.notifyType ?? "info",
        });
        break;
      }
      case "setStatus":
        setExtensionStatuses((prev) => {
          const rest = prev.filter((item) => item.key !== request.statusKey);
          return request.statusText !== undefined
            ? [...rest, { key: request.statusKey, text: request.statusText }]
            : rest;
        });
        break;
      case "setWidget":
        setExtensionWidgets((prev) => updateExtensionWidgets(
          prev,
          request.widgetKey,
          request.widgetLines,
          request.widgetPlacement,
        ));
        break;
      case "setTitle":
        if (request.title) document.title = stripAnsi(request.title);
        break;
      case "set_editor_text":
        // pi's editor setText(): the draft is replaced (an empty text clears it).
        chatInputRef?.current?.setText(stripAnsi(request.text));
        break;
      case "custom":
        setExtensionCustomUis((queue) => request.closed
          ? removeExtensionUiRequest(queue, request.id)
          : upsertExtensionUiRequest(queue, request));
        break;
    }
  }, [addNotice, onAttentionNeeded, chatInputRef]);

  return {
    extensionDialogs, setExtensionDialogs, extensionCustomUis, setExtensionCustomUis, extensionUiCountRef,
    extensionStatuses, setExtensionStatuses, extensionWidgets, setExtensionWidgets,
    // The head of each queue is on screen; the rest wait behind it.
    extensionDialog: extensionDialogs[0] ?? null,
    waitingExtensionDialogCount: Math.max(0, extensionDialogs.length - 1),
    extensionCustomUi: extensionCustomUis[0] ?? null,
    waitingExtensionCustomUiCount: Math.max(0, extensionCustomUis.length - 1),
    respondToExtensionUi, sendExtensionCustomInput, handleExtensionUiRequest,
  };
}
export type ExtensionUi = ReturnType<typeof useExtensionUi>;
