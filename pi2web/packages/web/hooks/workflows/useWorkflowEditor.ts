// [agentic-fork] The workflow editor's controller (09-ui.md §3): the EditorStore's state and the
// parts around it (saving, run, builder, versions, canvas edits, keys, dialogs), wired to share one
// banner. The editor's views take what they show and do from here.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { WorkflowResponse } from "@/lib/api/workflows";
import type { EditorStore } from "@/lib/workflows/client/editor-store";
import type { EditorBanner, EditorTab } from "@/lib/workflows/client/editor-ui";
import { previewWorkflow, versionPreview } from "@/lib/workflows/client/preview";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import { useCanvasEditing } from "./useCanvasEditing";
import { useCanvasViewport } from "./useCanvasViewport";
import { useEditorCatalogs } from "./useEditorCatalogs";
import { useEditorDialogs } from "./useEditorDialogs";
import { useEditorRun } from "./useEditorRun";
import { useEditorShortcuts } from "./useEditorShortcuts";
import { useLeaveGuard } from "./useLeaveGuard";
import { useTestWebhook } from "./useTestWebhook";
import { useWorkflowBuilder } from "./useWorkflowBuilder";
import { useWorkflowPersistence } from "./useWorkflowPersistence";
import { useWorkflowValidation } from "./useWorkflowValidation";
import { useWorkflowVersions } from "./useWorkflowVersions";

interface Options {
  store: EditorStore;
  initial: WorkflowResponse | null;
  tab: EditorTab;
  typesByName: Map<string, NodeTypeDescription>;
  /** The workflows page's leave guard, which the editor sets while it has unsaved changes. */
  setLeaveGuard: (guard: (() => boolean | Promise<boolean>) | null) => void;
}

export function useWorkflowEditor({ store, initial, tab, typesByName, setLeaveGuard }: Options) {
  const mobile = useIsMobile();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { workflow } = state;
  const [banner, setBanner] = useState<EditorBanner | null>(null);

  const validation = useWorkflowValidation(workflow);
  const { setIssues } = validation;
  const catalogs = useEditorCatalogs(workflow.nodes);
  const persistence = useWorkflowPersistence({ store, workflowId: workflow.id, initial, setIssues, setBanner });
  const leave = useLeaveGuard({ dirty: state.dirty, save: persistence.save, setLeaveGuard });
  const testWebhook = useTestWebhook(store, workflow.id, setBanner);
  const builder = useWorkflowBuilder({ store, workflow, mobile, setIssues, setActivation: persistence.setActivation, setBanner });
  const run = useEditorRun({
    store, workflowId: workflow.id, nodes: workflow.nodes, tab, typesByName, setBanner,
    takeTestCall: testWebhook.takeTestCall, onBuilderProposal: builder.onProposalEvent,
  });
  const versions = useWorkflowVersions({ store, workflowId: workflow.id, setIssues, setBanner });

  // A shown version, else the builder's proposal, is drawn over the current state, read-only.
  const preview = useMemo(() => {
    if (versions.view) return versionPreview(versions.view, versions.base?.workflow ?? workflow);
    return builder.proposal ? previewWorkflow(builder.proposal, workflow) : null;
  }, [builder.proposal, workflow, versions.view, versions.base]);

  const dialogs = useEditorDialogs();
  const { setCreator, setNdv, setPreviewNdv } = dialogs;
  useEffect(() => {
    if (!preview) setPreviewNdv(null);
  }, [preview, setPreviewNdv]);

  const viewport = useCanvasViewport();
  const onAdded = useCallback((name: string, openDetails: boolean) => {
    setCreator(null);
    if (openDetails) setNdv(name);
  }, [setCreator, setNdv]);
  const editing = useCanvasEditing({
    store, viewport, typesByName, serverPorts: validation.serverPorts,
    projectCwd: initial?.scope === "project" ? initial.projectCwd : undefined,
    credentials: catalogs.credentials, lastOutput: run.lastOutput, setBanner, onAdded,
  });
  const runAction = useEditorShortcuts({
    tab, store, mobile, typesByName, previewing: Boolean(builder.proposal || versions.view), dialogs, editing, viewport,
    startRun: run.startRun, save: persistence.save, toggleBuilder: builder.toggle,
  });

  return {
    store, state, workflow, tab, mobile, typesByName, banner, setBanner,
    validation, catalogs, persistence, leave, testWebhook, builder, run, versions, preview, dialogs, viewport, editing, runAction,
    /** Nothing but sticky notes. */
    empty: workflow.nodes.every((node) => node.type === "core.stickyNote"),
  };
}

export type WorkflowEditorController = ReturnType<typeof useWorkflowEditor>;
