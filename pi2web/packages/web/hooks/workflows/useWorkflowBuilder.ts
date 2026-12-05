// [agentic-fork] Build with pi in the editor (10-builder.md §4): the panel, the builder session, its
// open proposal with Accept and Discard, and the editor's unsaved state, which the builder's
// workflow_get reads. "Build with pi" from the list opens the panel right away (09 §2.1).
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi, WorkflowApiError, type ActivationState, type BuilderProposal } from "@/lib/api/workflows";
import type { EditorStore } from "@/lib/workflows/client/editor-store";
import { errorBanner, type ShowBanner } from "@/lib/workflows/client/editor-ui";
import type { Issue, WorkflowFile } from "@/lib/workflows/types";

interface Options {
  store: EditorStore;
  workflow: WorkflowFile;
  mobile: boolean;
  setIssues: (issues: Issue[]) => void;
  setActivation: (activation: ActivationState) => void;
  setBanner: ShowBanner;
}

const openedFromList = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("builder") === "1";

export function useWorkflowBuilder({ store, workflow, mobile, setIssues, setActivation, setBanner }: Options) {
  const { t } = useI18n();
  const workflowId = workflow.id;
  const [open, setOpen] = useState(openedFromList);
  const [session, setSession] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<BuilderProposal | null>(null);
  const [proposalBusy, setProposalBusy] = useState(false);

  const loadProposal = useCallback(async () => {
    try {
      const { proposal: current } = await workflowApi.builderProposal(workflowId);
      setProposal(current ?? null);
      // A proposal comes with its conversation.
      if (current && !mobile) setOpen(true);
    } catch {
      // the preview stays as it was
    }
  }, [workflowId, mobile]);

  useEffect(() => {
    let live = true;
    void workflowApi.builderSession(workflowId).then(({ sessionId }) => {
      if (live && sessionId) setSession(sessionId);
    }).catch(() => undefined);
    void loadProposal();
    return () => {
      live = false;
    };
  }, [workflowId, loadProposal]);

  /** The workflow's event stream says the builder opened or dropped a proposal. */
  const onProposalEvent = useCallback((proposalId: string | null) => {
    if (proposalId) void loadProposal();
    else setProposal(null);
  }, [loadProposal]);

  // Unsaved edits reach the builder 1 s after typing stops.
  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(() => void workflowApi.putBuilderDraft(store.getSnapshot().workflow).catch(() => undefined), 1000);
    return () => window.clearTimeout(timer);
  }, [session, workflow, store]);

  const send = useCallback(async (message: string) => {
    setOpen(true);
    setBusy(true);
    try {
      await workflowApi.putBuilderDraft(store.getSnapshot().workflow).catch(() => undefined);
      const { sessionId } = await workflowApi.sendBuilder(workflowId, { message });
      setSession(sessionId);
    } catch (reason) {
      setBanner(errorBanner(reason));
    } finally {
      setBusy(false);
    }
  }, [store, workflowId, setBanner]);

  /** Accept: the server saves with source "builder"; here it is one undo step (10 §4). */
  const accept = useCallback(async (nodeNames?: string[]) => {
    if (!proposal) return;
    setProposalBusy(true);
    try {
      const current = store.getSnapshot().workflow;
      await workflowApi.putBuilderDraft(current);
      const response = await workflowApi.acceptProposal(workflowId, proposal.id, current.versionId, nodeNames);
      store.apply("builder", () => response.workflow);
      store.markSaved(response.workflow);
      setIssues(response.issues);
      setActivation(response.activation);
      setProposal(null);
      setBanner(null);
    } catch (reason) {
      if (reason instanceof WorkflowApiError && reason.code === "version_conflict") {
        // The workflow was saved elsewhere meanwhile: the builder proposes again against it.
        setProposal(null);
        setBanner({ kind: "info", text: t("workflows.builder.conflict") });
        void send(t("workflows.builder.conflictMessage"));
      } else {
        setBanner(errorBanner(reason));
      }
    } finally {
      setProposalBusy(false);
    }
  }, [proposal, store, workflowId, send, t, setIssues, setActivation, setBanner]);

  const reject = useCallback(async () => {
    if (!proposal) return;
    setProposalBusy(true);
    try {
      await workflowApi.rejectProposal(workflowId, proposal.id);
    } catch {
      // already gone
    } finally {
      setProposal(null);
      setProposalBusy(false);
    }
  }, [proposal, workflowId]);

  const toggle = useCallback(() => setOpen((value) => !value), []);
  const close = useCallback(() => setOpen(false), []);

  return { open, toggle, close, session, busy, proposal, proposalBusy, send, accept, reject, onProposalEvent };
}
