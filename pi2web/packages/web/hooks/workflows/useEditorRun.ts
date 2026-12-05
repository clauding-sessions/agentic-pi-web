// [agentic-fork] The editor's run (09-ui.md §3.4): Execute workflow and Execute step, the live
// events of the workflow (the editor's own run drawn on the canvas, the others buffered until a run
// claims them), the finished run's data, and "Debug in editor" (A4.2).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { subscribeExecutions, workflowApi, type ExecutionDetail } from "@/lib/api/workflows";
import { takeDebugRequest } from "@/lib/workflows/client/debug-handoff";
import type { EditorStore } from "@/lib/workflows/client/editor-store";
import { errorBanner, type EditorTab, type ShowBanner } from "@/lib/workflows/client/editor-ui";
import { EMPTY_RUN_VIEW, isFinished, reduceRunEvent, renameAllInRun, renamesBetween, runViewFromRunData, type RunView } from "@/lib/workflows/client/run-state";
import { compareByPosition } from "@/lib/workflows/graph";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import type { ExecutionEvent, Item, WorkflowNode } from "@/lib/workflows/types";

export interface EditorRun {
  executionId?: string;
  view: RunView;
  detail?: ExecutionDetail;
}

interface Options {
  store: EditorStore;
  workflowId: string;
  nodes: WorkflowNode[];
  tab: EditorTab;
  typesByName: Map<string, NodeTypeDescription>;
  setBanner: ShowBanner;
  /** True when a manual run that just started is the test call the editor listens for. */
  takeTestCall: () => boolean;
  /** The builder opened (id) or dropped (null) a proposal. */
  onBuilderProposal: (proposalId: string | null) => void;
}

const startedView = (executionId: string): RunView => ({ executionId, status: "running", nodes: {} });

export function useEditorRun({ store, workflowId, nodes, tab, typesByName, setBanner, takeTestCall, onBuilderProposal }: Options) {
  const { t } = useI18n();
  const [run, setRun] = useState<EditorRun>({ view: EMPTY_RUN_VIEW });
  const [trigger, setTrigger] = useState("");
  const buffered = useRef(new Map<string, ExecutionEvent[]>());
  const currentExecution = useRef<string | undefined>(undefined);
  const builderProposalRef = useRef(onBuilderProposal);
  const takeTestCallRef = useRef(takeTestCall);
  useEffect(() => {
    builderProposalRef.current = onBuilderProposal;
    takeTestCallRef.current = takeTestCall;
  }, [onBuilderProposal, takeTestCall]);

  // The last run follows every rename, also one an undo or redo makes (node ids stay).
  const namesBefore = useRef(nodes);
  useEffect(() => {
    const changes = renamesBetween(namesBefore.current, nodes);
    namesBefore.current = nodes;
    if (changes.length) setRun((current) => renameAllInRun(current, changes));
  }, [nodes]);

  const finishRun = useCallback(async (executionId: string) => {
    try {
      const detail = await workflowApi.execution(executionId);
      if (currentExecution.current !== executionId) return;
      setRun({ executionId, view: runViewFromRunData(detail.runData, detail.execution.status, executionId), detail });
    } catch {
      // the live view stays
    }
  }, []);

  const applyEvent = useCallback((event: ExecutionEvent) => {
    setRun((current) => ({ ...current, view: reduceRunEvent(current.view, event) }));
    if (event.type === "execution_finished" && "executionId" in event) void finishRun(event.executionId);
  }, [finishRun]);

  /** The editor's run is now `executionId`: the events that came before it are applied. */
  const adopt = useCallback((executionId: string) => {
    currentExecution.current = executionId;
    setRun({ executionId, view: startedView(executionId) });
    for (const earlier of buffered.current.get(executionId) ?? []) applyEvent(earlier);
    buffered.current.delete(executionId);
  }, [applyEvent]);

  useEffect(() => subscribeExecutions({ workflowId }, (event) => {
    if (event.type === "queue_changed") return;
    if (event.type === "builder_proposal") {
      builderProposalRef.current(event.proposalId);
      return;
    }
    // A test webhook call while the editor listens: its manual run becomes the editor's run.
    if (event.type === "execution_started" && event.mode === "manual" && event.executionId !== currentExecution.current && takeTestCallRef.current()) {
      adopt(event.executionId);
      applyEvent(event);
      return;
    }
    if (event.executionId === currentExecution.current) applyEvent(event);
    else {
      const list = buffered.current.get(event.executionId) ?? [];
      list.push(event);
      buffered.current.set(event.executionId, list.slice(-200));
    }
  }), [workflowId, adopt, applyEvent]);

  // "Debug in editor": the run's outputs become pin data, one undo step; taken when the editor tab shows.
  useEffect(() => {
    const executionId = tab === "editor" ? takeDebugRequest(workflowId) : null;
    if (!executionId) return;
    void workflowApi.execution(executionId).then((detail) => {
      const pins: Record<string, Item[]> = {};
      for (const [name, runs] of Object.entries(detail.runData ?? {})) {
        const last = runs[runs.length - 1];
        const items = last?.executionStatus === "success" ? last.data?.main?.[0] : undefined;
        if (items?.length && store.getSnapshot().workflow.nodes.some((node) => node.name === name)) pins[name] = items.map((item) => ({ json: item.json }));
      }
      if (!Object.keys(pins).length) return;
      store.apply("pin", (draft) => ({ ...draft, pinData: { ...(draft.pinData ?? {}), ...pins } }));
      setRun({ executionId, view: runViewFromRunData(detail.runData, detail.execution.status, executionId), detail });
      setBanner({ kind: "info", text: t("workflows.exec.debugLoaded", { count: Object.keys(pins).length }) });
    }).catch((reason: unknown) => setBanner(errorBanner(reason)));
  }, [workflowId, tab, store, t, setBanner]);

  const triggers = useMemo(() => nodes.filter((node) => typesByName.get(node.type)?.isTrigger && !node.disabled).sort(compareByPosition), [nodes, typesByName]);
  const running = Boolean(run.executionId) && !isFinished(run.view.status);

  const startRun = useCallback(async (destinationNode?: string) => {
    setBanner(null);
    try {
      const triggerNode = triggers.length > 1 ? (trigger || triggers[0].name) : undefined;
      // Execute step reuses the last run's data for clean ancestors (02 §12).
      const previous = destinationNode && run.executionId && isFinished(run.view.status) ? run.executionId : undefined;
      const { executionId } = await workflowApi.run(workflowId, { workflow: store.getSnapshot().workflow, ...(triggerNode ? { triggerNode } : {}), ...(destinationNode ? { destinationNode } : {}), ...(previous ? { previousExecutionId: previous } : {}) });
      adopt(executionId);
    } catch (reason) {
      setBanner(errorBanner(reason));
    }
  }, [workflowId, store, triggers, trigger, adopt, run.executionId, run.view.status, setBanner]);

  const stopRun = useCallback(async () => {
    if (!run.executionId) return;
    await workflowApi.stopExecution(run.executionId).catch(() => undefined);
  }, [run.executionId]);

  /** A node's items in the last run's first output. */
  const lastOutput = useCallback((name: string): Item[] | undefined => {
    const runs = run.detail?.runData?.[name];
    return runs?.[runs.length - 1]?.data?.main?.[0] ?? undefined;
  }, [run.detail]);

  return { run, running, triggers, trigger, setTrigger, startRun, stopRun, lastOutput };
}
