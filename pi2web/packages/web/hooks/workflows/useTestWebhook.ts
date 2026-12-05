// [agentic-fork] "Listen for test event" on a webhook node (09-ui.md §6): the server listens on the
// test URL for 120 s; the first call's manual run becomes the editor's run.
import { useCallback, useEffect, useRef, useState } from "react";
import { workflowApi } from "@/lib/api/workflows";
import type { EditorStore } from "@/lib/workflows/client/editor-store";
import { errorBanner, type ShowBanner } from "@/lib/workflows/client/editor-ui";

export interface TestListening {
  node: string;
  url: string;
  expiresAt: string;
}

export function useTestWebhook(store: EditorStore, workflowId: string, setBanner: ShowBanner) {
  const [listening, setListening] = useState<TestListening | null>(null);
  const listeningRef = useRef<TestListening | null>(null);
  useEffect(() => {
    listeningRef.current = listening;
  }, [listening]);

  const listen = useCallback(async (nodeName: string) => {
    try {
      const { testUrl, expiresAt } = await workflowApi.listenTestWebhook(workflowId, nodeName, store.getSnapshot().workflow);
      setListening({ node: nodeName, url: testUrl, expiresAt });
    } catch (reason) {
      setBanner(errorBanner(reason));
    }
  }, [workflowId, store, setBanner]);

  const stopListening = useCallback(() => {
    setListening(null);
    void workflowApi.stopTestWebhook(workflowId).catch(() => undefined);
  }, [workflowId]);

  useEffect(() => {
    if (!listening) return;
    const timer = window.setTimeout(() => setListening(null), Math.max(0, Date.parse(listening.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [listening]);

  /** A manual run started while listening is the test call's: listening ends, and true says so. */
  const takeTestCall = useCallback(() => {
    if (!listeningRef.current) return false;
    listeningRef.current = null;
    setListening(null);
    return true;
  }, []);

  return { listening, listen, stopListening, takeTestCall };
}
