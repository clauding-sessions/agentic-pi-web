// [agentic-fork] Saving the editor's workflow and switching it on (09-ui.md §2.3, §8): Save with its
// version check, activation, and the answers to a change made elsewhere (Reload, Keep mine), which
// a focus of the tab notices.
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi, WorkflowApiError, type ActivationState, type WorkflowResponse } from "@/lib/api/workflows";
import { errorMessage } from "@/lib/errors";
import type { EditorStore } from "@/lib/workflows/client/editor-store";
import { errorBanner, type ShowBanner } from "@/lib/workflows/client/editor-ui";
import type { Issue } from "@/lib/workflows/types";

interface Options {
  store: EditorStore;
  workflowId: string;
  initial: WorkflowResponse | null;
  setIssues: (issues: Issue[]) => void;
  setBanner: ShowBanner;
}

export function useWorkflowPersistence({ store, workflowId, initial, setIssues, setBanner }: Options) {
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);
  const [activation, setActivation] = useState<ActivationState>(initial?.activation ?? { active: store.getSnapshot().workflow.active });
  const [manager, setManager] = useState(initial?.manager);
  const [webhookBase, setWebhookBase] = useState(initial?.webhookBaseUrl ?? (typeof window !== "undefined" ? window.location.origin : ""));
  // Nodes whose public link stays empty while the public listener is off (T9.4/7), as of the last save.
  const [unreachableNodes, setUnreachableNodes] = useState(initial?.unreachableNodes ?? []);

  const save = useCallback(async () => {
    const current = store.getSnapshot().workflow;
    setSaving(true);
    try {
      const response = await workflowApi.save(current, current.versionId);
      store.markSaved(response.workflow);
      setIssues(response.issues);
      setActivation(response.activation);
      if (response.manager) setManager(response.manager);
      if (response.webhookBaseUrl) setWebhookBase(response.webhookBaseUrl);
      setUnreachableNodes(response.unreachableNodes ?? []);
      setBanner(response.activation.error ? { kind: "error", text: t("workflows.active.reactivateFailed", { message: response.activation.error }) } : null);
      return true;
    } catch (reason) {
      setBanner(reason instanceof WorkflowApiError && reason.code === "version_conflict" ? { kind: "conflict", text: t("workflows.editor.conflict") } : errorBanner(reason));
      return false;
    } finally {
      setSaving(false);
    }
  }, [store, t, setIssues, setBanner]);

  /** Activation runs the saved version, so unsaved changes are saved first (n8n asks the same). */
  const toggleActive = useCallback(async (next: boolean) => {
    if (next && store.getSnapshot().dirty && !(await save())) return;
    try {
      const { activation: state } = await workflowApi.activate(workflowId, next);
      // `active` lives in the file, outside versions; the editor's draft keeps its own edits.
      setActivation(state);
      setBanner(null);
    } catch (reason) {
      const issues = reason instanceof WorkflowApiError ? (reason.details as { issues?: Issue[] } | undefined)?.issues : undefined;
      const detail = issues?.length ? issues.map((issue) => (issue.nodeName ? `${issue.nodeName}: ${issue.message}` : issue.message)).join(" · ") : errorMessage(reason);
      setBanner({ kind: "error", text: t("workflows.active.failed", { message: detail }) });
    }
  }, [store, save, workflowId, t, setBanner]);

  // A change saved elsewhere: checked when the tab regains focus.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "visible") return;
      workflowApi.get(workflowId).then(({ workflow: latest }) => {
        if (latest.versionId !== store.getSnapshot().workflow.versionId) {
          setBanner({ kind: "external", text: t("workflows.editor.externalChange"), versionId: latest.versionId });
        }
      }).catch(() => undefined);
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [store, workflowId, t, setBanner]);

  const reloadFromServer = useCallback(async () => {
    const { workflow: latest, unreachableNodes: unreachable } = await workflowApi.get(workflowId);
    store.reset(latest);
    setUnreachableNodes(unreachable ?? []);
    setBanner(null);
  }, [store, workflowId, setBanner]);

  const keepMine = useCallback(async (versionId?: string) => {
    const target = versionId ?? (await workflowApi.get(workflowId)).workflow.versionId;
    store.rebase(target);
    setBanner(null);
  }, [store, workflowId, setBanner]);

  return { saving, save, activation, setActivation, manager, webhookBase, unreachableNodes, toggleActive, reloadFromServer, keepMine };
}
