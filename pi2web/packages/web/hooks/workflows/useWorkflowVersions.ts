// [agentic-fork] Versions in the editor (09-ui.md §9): the panel, the saved version shown on the
// canvas, the version it is compared against (another one, or the current state), and Restore.
import { useCallback, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi, WorkflowApiError } from "@/lib/api/workflows";
import { errorMessage } from "@/lib/errors";
import type { EditorStore } from "@/lib/workflows/client/editor-store";
import { errorBanner, type ShowBanner } from "@/lib/workflows/client/editor-ui";
import type { ShownVersion } from "@/lib/workflows/client/preview";
import type { Issue } from "@/lib/workflows/types";

interface Options {
  store: EditorStore;
  workflowId: string;
  setIssues: (issues: Issue[]) => void;
  setBanner: ShowBanner;
}

export function useWorkflowVersions({ store, workflowId, setIssues, setBanner }: Options) {
  const { t } = useI18n();
  const [panelOpen, setPanelOpen] = useState(false);
  const [view, setView] = useState<ShownVersion | null>(null);
  const [base, setBase] = useState<ShownVersion | null>(null);

  const load = useCallback(async (versionId: string, show: (version: ShownVersion) => void) => {
    try {
      const { workflow } = await workflowApi.version(workflowId, versionId);
      show({ versionId, workflow });
    } catch (reason) {
      setBanner(errorBanner(reason));
    }
  }, [workflowId, setBanner]);

  /** Shows a version on the canvas (null: the current state); a base that was that version becomes the current state. */
  const select = useCallback((versionId: string | null) => {
    if (versionId === base?.versionId) setBase(null);
    if (!versionId) setView(null);
    else void load(versionId, setView);
  }, [base, load]);

  const compareWith = useCallback((versionId: string | null) => {
    if (!versionId) setBase(null);
    else void load(versionId, setBase);
  }, [load]);

  /** Back to the current state, the panel staying open. */
  const leave = useCallback(() => {
    setView(null);
    setBase(null);
  }, []);

  const closePanel = useCallback(() => {
    setPanelOpen(false);
    leave();
  }, [leave]);

  const openPanel = useCallback(() => setPanelOpen(true), []);

  const restore = useCallback(async () => {
    if (!view) return;
    const current = store.getSnapshot().workflow;
    try {
      const response = await workflowApi.save({ ...view.workflow, id: current.id, active: current.active }, current.versionId, "restore");
      store.apply("replace", () => response.workflow);
      store.markSaved(response.workflow);
      setIssues(response.issues);
      setView(null);
      setBanner({ kind: "info", text: t("workflows.versions.restored") });
    } catch (reason) {
      setBanner({ kind: reason instanceof WorkflowApiError && reason.code === "version_conflict" ? "conflict" : "error", text: errorMessage(reason) });
    }
  }, [view, store, t, setIssues, setBanner]);

  return { panelOpen, openPanel, closePanel, view, base, select, compareWith, leave, restore };
}
