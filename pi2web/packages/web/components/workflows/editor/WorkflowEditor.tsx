"use client";

// [agentic-fork] The workflow editor (09-ui.md §3): header with name, tags, Editor | Executions and
// Save; the canvas with its footer (zoom, tidy up, undo, Execute workflow); the Node Creator on the
// right; the NDV as a modal. All edits go through the EditorStore as undo steps.

import { ReactFlowProvider, type ReactFlowInstance } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { buildGraph, compareByPosition } from "@/lib/workflows/graph";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import { subscribeExecutions, workflowApi, WorkflowApiError, type ActivationState, type AgentCatalogEntry, type BuilderProposal, type CredentialListItem, type ExecutionDetail as Detail, type WorkflowResponse } from "@/lib/workflows/client/api";
import { copyFragment, parseFragment, pasteFragment, type WorkflowFragment } from "@/lib/workflows/client/clipboard";
import * as ops from "@/lib/workflows/client/editor-ops";
import { takeDebugRequest } from "@/lib/workflows/client/debug-handoff";
import { EditorStore } from "@/lib/workflows/client/editor-store";
import { tidyUp } from "@/lib/workflows/client/layout";
import { defaultNodeName } from "@/lib/workflows/client/node-search";
import { mainOutputs, resolveNodePorts, type ServerPorts } from "@/lib/workflows/client/ports";
import { EMPTY_RUN_VIEW, isFinished, reduceRunEvent, renameAllInRun, renamesBetween, runViewFromRunData, type RunView } from "@/lib/workflows/client/run-state";
import { editorActionFor, isTypingTarget, SHORTCUT_TABLE, type EditorAction } from "@/lib/workflows/client/shortcuts";
import type { ConnectionType, ExecutionEvent, Issue, Item } from "@/lib/workflows/types";
import { WorkflowCanvas } from "../canvas/WorkflowCanvas";
import { nodeBox, type CanvasNodeActions, type WfFlowNode } from "../canvas/CanvasNode";
import type { WfFlowEdge } from "../canvas/CanvasEdge";
import { ExecutionDetail } from "../executions/ExecutionDetail";
import { ExecutionsList } from "../executions/ExecutionsList";
import { NodeDetailsView } from "../ndv/NodeDetailsView";
import { useWorkflows } from "../WorkflowsApp";
import { Spinner, WfIcon } from "../icons";
import { NodeCreator, type CreatorPreset } from "./NodeCreator";
import { WorkflowSettingsDialog } from "./WorkflowSettingsDialog";
import { ActiveToggle } from "../ActiveToggle";
import type { WebhookInfo } from "../ndv/NodeExtras";
import { BuilderPanel, BuilderPrompt } from "../builder/BuilderPanel";
import { EvaluationsPanel } from "./EvaluationsPanel";
import { VersionsPanel } from "./VersionsPanel";
import { diffWorkflows } from "@/lib/workflows/builder/proposal";
import type { WorkflowFile } from "@/lib/workflows/types";
import { previewWorkflow, ProposalBar } from "../builder/ProposalBar";

type CreatorState =
  | { mode: "trigger" | "action" | "all"; from?: { node: string; output: number }; edge?: ops.ConnectInput; at?: [number, number]; subnode?: { agent: string; port: ConnectionType } }
  | null;

type MenuState = { kind: "node"; name: string; x: number; y: number } | { kind: "pane"; x: number; y: number; flow: [number, number] } | null;

interface EditorRun {
  executionId?: string;
  view: RunView;
  detail?: Detail;
}

let memoryClipboard: string | null = null;

export function WorkflowEditor({ id, tab, executionId }: { id: string; tab: "editor" | "executions" | "evaluations"; executionId?: string }) {
  const { t } = useI18n();
  const { typesByName, types, navigate } = useWorkflows();
  const [store, setStore] = useState<EditorStore | null>(null);
  const [initial, setInitial] = useState<WorkflowResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    workflowApi.get(id)
      .then((response) => {
        if (!live) return;
        setInitial(response);
        setStore(new EditorStore(response.workflow));
      })
      .catch((reason: unknown) => live && setLoadError(reason instanceof WorkflowApiError && reason.code === "not_found" ? t("workflows.editor.notFound") : String(reason instanceof Error ? reason.message : reason)));
    return () => {
      live = false;
    };
  }, [id, t]);

  if (loadError) {
    return (
      <div className="wf-page-center">
        <p className="wf-banner wf-banner-error">{loadError}</p>
        <button type="button" className="wf-btn" onClick={() => navigate("/workflows")}>{t("workflows.back")}</button>
      </div>
    );
  }
  if (!store || !types.length) return <div className="wf-page-center"><p className="wf-muted">{t("workflows.loading")}</p></div>;
  return (
    <ReactFlowProvider>
      <EditorBody store={store} initial={initial} tab={tab} executionId={executionId} typesByName={typesByName} types={types} />
    </ReactFlowProvider>
  );
}

interface BodyProps {
  store: EditorStore;
  initial: WorkflowResponse | null;
  tab: "editor" | "executions" | "evaluations";
  executionId?: string;
  typesByName: Map<string, NodeTypeDescription>;
  types: NodeTypeDescription[];
}

function EditorBody({ store, initial, tab, executionId, typesByName, types }: BodyProps) {
  const { t } = useI18n();
  const mobile = useIsMobile();
  const { navigate, setLeaveGuard } = useWorkflows();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { workflow, selection, dirty } = state;
  const [issues, setIssues] = useState<Issue[]>([]);
  const [serverPorts, setServerPorts] = useState<ServerPorts>({});
  const [creator, setCreator] = useState<CreatorState>(null);
  const [ndv, setNdv] = useState<string | null>(null);
  const [previewNdv, setPreviewNdv] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState>(null);
  const [rename, setRename] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ kind: "error" | "info" | "conflict" | "external"; text: string; versionId?: string } | null>(null);
  const [run, setRun] = useState<EditorRun>({ view: EMPTY_RUN_VIEW });
  // The last run follows every rename, also one an undo or redo makes (node ids stay).
  const namesBefore = useRef(state.workflow.nodes);
  useEffect(() => {
    const changes = renamesBetween(namesBefore.current, state.workflow.nodes);
    namesBefore.current = state.workflow.nodes;
    if (changes.length) setRun((current) => renameAllInRun(current, changes));
  }, [state.workflow.nodes]);
  const [trigger, setTrigger] = useState<string>("");
  const [tagDraft, setTagDraft] = useState<string | null>(null);
  const [activation, setActivation] = useState<ActivationState>(initial?.activation ?? { active: state.workflow.active });
  const [manager, setManager] = useState(initial?.manager);
  const [webhookBase, setWebhookBase] = useState(initial?.webhookBaseUrl ?? (typeof window !== "undefined" ? window.location.origin : ""));
  const [credentials, setCredentials] = useState<CredentialListItem[]>([]);
  const [listening, setListening] = useState<{ node: string; url: string; expiresAt: string } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [headMenu, setHeadMenu] = useState(false);
  // Build with pi (10-builder.md §4): the panel, the builder session and its open proposal.
  // "Build with pi" from the list opens the builder right away (09 §2.1).
  const [builderOpen, setBuilderOpen] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("builder") === "1");
  const [builderSession, setBuilderSession] = useState<string | null>(null);
  const [builderBusy, setBuilderBusy] = useState(false);
  const [proposal, setProposal] = useState<BuilderProposal | null>(null);
  const [proposalBusy, setProposalBusy] = useState(false);
  // Versions (09 §9): the panel and the version shown on the canvas.
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versionView, setVersionView] = useState<{ versionId: string; workflow: WorkflowFile } | null>(null);
  // The version compared against (09 §9): another saved version, or null for the current state.
  const [versionBase, setVersionBase] = useState<{ versionId: string; workflow: WorkflowFile } | null>(null);
  const listeningRef = useRef<typeof listening>(null);
  listeningRef.current = listening;
  const flow = useRef<ReactFlowInstance<WfFlowNode, WfFlowEdge> | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<[number, number] | null>(null);
  const buffered = useRef(new Map<string, ExecutionEvent[]>());
  const currentExecution = useRef<string | undefined>(undefined);

  const boxOf = useCallback((name: string) => {
    const node = workflow.nodes.find((entry) => entry.name === name);
    return node ? nodeBox(node, typesByName.get(node.type)) : { width: 100, height: 100 };
  }, [workflow.nodes, typesByName]);

  // Validation (issues and the ports of dynamic node types), debounced.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      workflowApi.validate(workflow).then((body) => {
        setIssues(body.issues);
        setServerPorts(body.ports ?? {});
      }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [workflow]);

  // Agent profiles for the Node Creator and the agent cards, for the folder of the first agent.
  const [profiles, setProfiles] = useState<AgentCatalogEntry[]>([]);
  const agentCwd = useMemo(() => {
    const value = workflow.nodes.find((node) => node.type === "pi.agent")?.parameters.cwd;
    return typeof value === "string" && value && !value.startsWith("=") ? value : undefined;
  }, [workflow.nodes]);
  const loadProfiles = useCallback(() => {
    workflowApi.agents(agentCwd).then((body) => setProfiles(body.profiles)).catch(() => undefined);
  }, [agentCwd]);
  useEffect(loadProfiles, [loadProfiles]);
  const agentCatalog = useMemo(() => new Map(profiles.map((profile) => [profile.name, profile])), [profiles]);

  const loadCredentials = useCallback(() => {
    workflowApi.credentials().then((body) => setCredentials(body.items)).catch(() => undefined);
  }, []);
  useEffect(loadCredentials, [loadCredentials]);

  // Unsaved changes: ask before leaving, with Save / Discard / Cancel (09 §2.3).
  const saveRef = useRef<() => Promise<boolean>>(async () => false);
  const [leaving, setLeaving] = useState<((proceed: boolean) => void) | null>(null);
  useEffect(() => {
    setLeaveGuard(dirty ? () => new Promise<boolean>((resolve) => setLeaving(() => resolve)) : null);
    if (!dirty) return () => setLeaveGuard(null);
    const onUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      setLeaveGuard(null);
    };
  }, [dirty, setLeaveGuard, t]);

  // External change: checked when the tab regains focus.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "visible") return;
      workflowApi.get(workflow.id).then(({ workflow: latest }) => {
        if (latest.versionId !== store.getSnapshot().workflow.versionId) {
          setBanner({ kind: "external", text: t("workflows.editor.externalChange"), versionId: latest.versionId });
        }
      }).catch(() => undefined);
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [store, workflow.id, t]);

  // Live events of this workflow; those of the editor's own run update the canvas.
  const finishRun = useCallback(async (executionIdToLoad: string) => {
    try {
      const detail = await workflowApi.execution(executionIdToLoad);
      if (currentExecution.current !== executionIdToLoad) return;
      setRun({ executionId: executionIdToLoad, view: runViewFromRunData(detail.runData, detail.execution.status, executionIdToLoad), detail });
    } catch {
      // the live view stays
    }
  }, []);

  const applyEvent = useCallback((event: ExecutionEvent) => {
    setRun((current) => ({ ...current, view: reduceRunEvent(current.view, event) }));
    if (event.type === "execution_finished" && "executionId" in event) void finishRun(event.executionId);
  }, [finishRun]);

  const builderEventRef = useRef<((proposalId: string | null) => void) | null>(null);
  useEffect(() => subscribeExecutions({ workflowId: workflow.id }, (event) => {
    if (event.type === "queue_changed") return;
    if (event.type === "builder_proposal") {
      builderEventRef.current?.(event.proposalId);
      return;
    }
    // A test webhook call while the editor listens: its manual run becomes the editor's run.
    if (event.type === "execution_started" && event.mode === "manual" && listeningRef.current && event.executionId !== currentExecution.current) {
      setListening(null);
      currentExecution.current = event.executionId;
      setRun({ executionId: event.executionId, view: { executionId: event.executionId, status: "running", nodes: {} } });
      for (const earlier of buffered.current.get(event.executionId) ?? []) applyEvent(earlier);
      buffered.current.delete(event.executionId);
      applyEvent(event);
      return;
    }
    if (event.executionId === currentExecution.current) applyEvent(event);
    else {
      const list = buffered.current.get(event.executionId) ?? [];
      list.push(event);
      buffered.current.set(event.executionId, list.slice(-200));
    }
  }), [workflow.id, applyEvent]);

  const running = Boolean(run.executionId) && !isFinished(run.view.status);

  // "Debug in editor" (A4.2): the run's outputs become pin data, one undo step; taken when the editor tab shows.
  useEffect(() => {
    const executionId = tab === "editor" ? takeDebugRequest(workflow.id) : null;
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
    }).catch((reason: unknown) => setBanner({ kind: "error", text: reason instanceof Error ? reason.message : String(reason) }));
  }, [workflow.id, tab, store, t]);

  // ---- Build with pi ---------------------------------------------------------------------
  const loadProposal = useCallback(async () => {
    try {
      const { proposal: open } = await workflowApi.builderProposal(workflow.id);
      setProposal(open ?? null);
      // A proposal comes with its conversation.
      if (open && !mobile) setBuilderOpen(true);
    } catch {
      // the preview stays as it was
    }
  }, [workflow.id, mobile]);
  useEffect(() => {
    let live = true;
    void workflowApi.builderSession(workflow.id).then(({ sessionId }) => {
      if (live && sessionId) setBuilderSession(sessionId);
    }).catch(() => undefined);
    void loadProposal();
    return () => {
      live = false;
    };
  }, [workflow.id, loadProposal]);
  useEffect(() => {
    builderEventRef.current = (proposalId) => {
      if (proposalId) void loadProposal();
      else setProposal(null);
    };
    return () => {
      builderEventRef.current = null;
    };
  }, [loadProposal, mobile]);
  // The builder's workflow_get reads the editor's state: unsaved edits reach it 1 s after typing stops.
  useEffect(() => {
    if (!builderSession) return;
    const timer = window.setTimeout(() => void workflowApi.putBuilderDraft(store.getSnapshot().workflow).catch(() => undefined), 1000);
    return () => window.clearTimeout(timer);
  }, [builderSession, workflow, store]);

  const sendToBuilder = useCallback(async (message: string) => {
    setBuilderOpen(true);
    setBuilderBusy(true);
    try {
      await workflowApi.putBuilderDraft(store.getSnapshot().workflow).catch(() => undefined);
      const { sessionId } = await workflowApi.sendBuilder(workflow.id, { message });
      setBuilderSession(sessionId);
    } catch (reason) {
      setBanner({ kind: "error", text: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setBuilderBusy(false);
    }
  }, [store, workflow.id]);

  /** Accept: the server saves with source "builder"; here it is one undo step (10 §4). */
  const acceptProposal = useCallback(async (nodeNames?: string[]) => {
    if (!proposal) return;
    setProposalBusy(true);
    try {
      const current = store.getSnapshot().workflow;
      await workflowApi.putBuilderDraft(current);
      const response = await workflowApi.acceptProposal(workflow.id, proposal.id, current.versionId, nodeNames);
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
        void sendToBuilder(t("workflows.builder.conflictMessage"));
      } else {
        setBanner({ kind: "error", text: reason instanceof Error ? reason.message : String(reason) });
      }
    } finally {
      setProposalBusy(false);
    }
  }, [proposal, store, workflow.id, sendToBuilder, t]);

  const rejectProposal = useCallback(async () => {
    if (!proposal) return;
    setProposalBusy(true);
    try {
      await workflowApi.rejectProposal(workflow.id, proposal.id);
    } catch {
      // already gone
    } finally {
      setProposal(null);
      setProposalBusy(false);
    }
  }, [proposal, workflow.id]);

  // A shown version reuses the builder's preview: its differences to the current state.
  const preview = useMemo(() => {
    if (versionView) {
      const base = versionBase?.workflow ?? workflow;
      const pseudo = { id: versionView.versionId, summary: "", workflow: versionView.workflow, diff: diffWorkflows(base, versionView.workflow), issues: [], baseVersionId: base.versionId, createdAt: "" };
      return previewWorkflow(pseudo, base);
    }
    return proposal ? previewWorkflow(proposal, workflow) : null;
  }, [proposal, workflow, versionView, versionBase]);
  const showBase = useCallback(async (versionId: string | null) => {
    if (!versionId) {
      setVersionBase(null);
      return;
    }
    try {
      const { workflow: version } = await workflowApi.version(workflow.id, versionId);
      setVersionBase({ versionId, workflow: version });
    } catch (reason) {
      setBanner({ kind: "error", text: reason instanceof Error ? reason.message : String(reason) });
    }
  }, [workflow.id]);
  const showVersion = useCallback(async (versionId: string | null) => {
    if (!versionId) {
      setVersionView(null);
      return;
    }
    try {
      const { workflow: version } = await workflowApi.version(workflow.id, versionId);
      setVersionView({ versionId, workflow: version });
    } catch (reason) {
      setBanner({ kind: "error", text: reason instanceof Error ? reason.message : String(reason) });
    }
  }, [workflow.id]);
  const restoreVersion = useCallback(async () => {
    if (!versionView) return;
    const current = store.getSnapshot().workflow;
    try {
      const response = await workflowApi.save({ ...versionView.workflow, id: current.id, active: current.active }, current.versionId, "restore");
      store.apply("replace", () => response.workflow);
      store.markSaved(response.workflow);
      setIssues(response.issues);
      setVersionView(null);
      setBanner({ kind: "info", text: t("workflows.versions.restored") });
    } catch (reason) {
      setBanner({ kind: reason instanceof WorkflowApiError && reason.code === "version_conflict" ? "conflict" : "error", text: reason instanceof Error ? reason.message : String(reason) });
    }
  }, [versionView, store, t]);
  const previewing = useRef(false);
  previewing.current = Boolean(proposal || versionView);

  const triggers = useMemo(() => workflow.nodes.filter((node) => typesByName.get(node.type)?.isTrigger && !node.disabled).sort(compareByPosition), [workflow.nodes, typesByName]);

  const startRun = useCallback(async (destinationNode?: string) => {
    setBanner(null);
    try {
      const triggerNode = triggers.length > 1 ? (trigger || triggers[0].name) : undefined;
      // Execute step reuses the last run's data for clean ancestors (02 §12).
      const previous = destinationNode && run.executionId && isFinished(run.view.status) ? run.executionId : undefined;
      const { executionId: started } = await workflowApi.run(workflow.id, { workflow: store.getSnapshot().workflow, ...(triggerNode ? { triggerNode } : {}), ...(destinationNode ? { destinationNode } : {}), ...(previous ? { previousExecutionId: previous } : {}) });
      currentExecution.current = started;
      setRun({ executionId: started, view: { executionId: started, status: "running", nodes: {} } });
      for (const event of buffered.current.get(started) ?? []) applyEvent(event);
      buffered.current.delete(started);
    } catch (reason) {
      setBanner({ kind: "error", text: reason instanceof Error ? reason.message : String(reason) });
    }
  }, [workflow.id, store, triggers, trigger, applyEvent, run.executionId, run.view.status]);

  const stopRun = useCallback(async () => {
    if (!run.executionId) return;
    await workflowApi.stopExecution(run.executionId).catch(() => undefined);
  }, [run.executionId]);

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
      setBanner(response.activation.error ? { kind: "error", text: t("workflows.active.reactivateFailed", { message: response.activation.error }) } : null);
      return true;
    } catch (reason) {
      if (reason instanceof WorkflowApiError && reason.code === "version_conflict") {
        setBanner({ kind: "conflict", text: t("workflows.editor.conflict") });
      } else {
        setBanner({ kind: "error", text: reason instanceof Error ? reason.message : String(reason) });
      }
      return false;
    } finally {
      setSaving(false);
    }
  }, [store, t]);

  saveRef.current = save;

  /** Activation runs the saved version, so unsaved changes are saved first (n8n asks the same). */
  const toggleActive = useCallback(async (next: boolean) => {
    if (next && store.getSnapshot().dirty && !(await save())) return;
    try {
      const { activation: state } = await workflowApi.activate(workflow.id, next);
      // `active` lives in the file, outside versions; the editor's draft keeps its own edits.
      setActivation(state);
      setBanner(null);
    } catch (reason) {
      const issues = reason instanceof WorkflowApiError ? (reason.details as { issues?: Issue[] } | undefined)?.issues : undefined;
      const detail = issues?.length ? issues.map((issue) => (issue.nodeName ? `${issue.nodeName}: ${issue.message}` : issue.message)).join(" · ") : reason instanceof Error ? reason.message : String(reason);
      setBanner({ kind: "error", text: t("workflows.active.failed", { message: detail }) });
    }
  }, [store, save, workflow.id, t]);

  const listen = useCallback(async (nodeName: string) => {
    try {
      const { testUrl, expiresAt } = await workflowApi.listenTestWebhook(workflow.id, nodeName, store.getSnapshot().workflow);
      setListening({ node: nodeName, url: testUrl, expiresAt });
    } catch (reason) {
      setBanner({ kind: "error", text: reason instanceof Error ? reason.message : String(reason) });
    }
  }, [workflow.id, store]);

  const stopListening = useCallback(() => {
    setListening(null);
    void workflowApi.stopTestWebhook(workflow.id).catch(() => undefined);
  }, [workflow.id]);

  useEffect(() => {
    if (!listening) return;
    const timer = window.setTimeout(() => setListening(null), Math.max(0, Date.parse(listening.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [listening]);

  const reloadFromServer = useCallback(async () => {
    const { workflow: latest } = await workflowApi.get(workflow.id);
    store.reset(latest);
    setBanner(null);
  }, [store, workflow.id]);

  const keepMine = useCallback(async (versionId?: string) => {
    const target = versionId ?? (await workflowApi.get(workflow.id)).workflow.versionId;
    store.rebase(target);
    setBanner(null);
  }, [store, workflow.id]);

  // ---- editing helpers -------------------------------------------------------------------
  const viewportCenter = useCallback((): [number, number] => {
    const rect = hostRef.current?.getBoundingClientRect();
    if (!flow.current || !rect) return [0, 0];
    const point = flow.current.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    return [point.x - 50, point.y - 50];
  }, []);

  const addNodeOfType = useCallback((type: NodeTypeDescription, context: NonNullable<CreatorState>, preset?: CreatorPreset) => {
    const current = store.getSnapshot().workflow;
    let position = context.at ?? viewportCenter();
    if (context.subnode) {
      // Below the agent, next to the sub-nodes it already has.
      const agent = current.nodes.find((node) => node.name === context.subnode!.agent);
      if (agent) {
        const existing = Object.entries(current.connections ?? {}).filter(([, byType]) => Object.entries(byType ?? {}).some(([portType, outputs]) => portType !== "main" && (outputs ?? []).flat().some((target) => target?.node === agent.name))).length;
        position = [agent.position[0] + existing * 100, agent.position[1] + 200];
      }
    }
    if (context.from) {
      const source = current.nodes.find((node) => node.name === context.from!.node);
      if (source) {
        const box = nodeBox(source, typesByName.get(source.type));
        const outputs = mainOutputs(resolveNodePorts(source, typesByName.get(source.type), serverPorts)).length;
        position = [source.position[0] + box.width + 120, source.position[1] + (context.from.output - (outputs - 1) / 2) * 140];
      }
    } else if (context.edge) {
      const source = current.nodes.find((node) => node.name === context.edge!.source);
      const target = current.nodes.find((node) => node.name === context.edge!.target);
      if (source && target) position = [(source.position[0] + target.position[0]) / 2, (source.position[1] + target.position[1]) / 2 + 60];
    }
    let added = "";
    store.apply(context.edge ? "insertNode" : "addNodes", (draft) => {
      // A project workflow's folder fills the node's folder fields (agent cwd, repository, …).
      const projectCwd = initial?.scope === "project" ? initial.projectCwd : undefined;
      const folders = projectCwd
        ? Object.fromEntries(type.properties.filter((property) => property.typeOptions?.loadOptionsMethod === "projects" && property.type === "string" && !property.default).map((property) => [property.name, projectCwd]))
        : {};
      const parameters = { ...folders, ...(preset?.parameters ?? {}) };
      const result = ops.addNode(draft, { type: type.type, typeVersion: type.defaultVersion, name: preset?.name ?? defaultNodeName(type), position, webhook: type.isWebhook, ...(Object.keys(parameters).length ? { parameters } : {}) });
      added = result.node.name;
      let next = result.workflow;
      if (context.subnode) next = ops.connect(next, { source: added, sourceOutput: 0, target: context.subnode.agent, targetInput: 0, type: context.subnode.port });
      if (context.from) next = ops.connect(next, { source: context.from.node, sourceOutput: context.from.output, target: added, targetInput: 0 });
      if (context.edge) {
        next = ops.insertOnConnection(next, context.edge, added);
        // Make room: everything right of the insert point moves one column.
        const at = result.node.position[0];
        const shift: Record<string, [number, number]> = {};
        for (const node of next.nodes) if (node.name !== added && node.position[0] >= at) shift[node.name] = [node.position[0] + 160, node.position[1]];
        next = ops.moveNodes(next, shift);
      }
      return next;
    }, { selection: [] });
    store.select(added ? [added] : []);
    setCreator(null);
    if (added && type.type !== "core.stickyNote" && !(context.subnode && preset)) setNdv(added);
  }, [store, viewportCenter, typesByName, serverPorts, initial]);

  const writeClipboard = useCallback((fragment: WorkflowFragment) => {
    const text = JSON.stringify(fragment, null, 2);
    memoryClipboard = text;
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  }, []);

  const pasteText = useCallback((text: string | null, at?: [number, number]) => {
    const fragment = text ? parseFragment(text) : null;
    if (!fragment || !fragment.nodes.length) return false;
    let pasted: string[] = [];
    let dropped: string[] = [];
    store.apply("paste", (draft) => {
      const result = pasteFragment(draft, fragment, at ?? pointer.current ?? undefined, new Set(credentials.map((entry) => entry.id)));
      pasted = result.names;
      dropped = result.droppedCredentials;
      // A pasted webhook gets a fresh webhook id, or two workflows would claim one path.
      const names = new Set(result.names);
      return {
        ...result.workflow,
        nodes: result.workflow.nodes.map((node) => (names.has(node.name) && typesByName.get(node.type)?.isWebhook && !node.webhookId ? { ...node, webhookId: globalThis.crypto.randomUUID() } : node)),
      };
    });
    store.select(pasted);
    if (dropped.length) setBanner({ kind: "info", text: t("workflows.editor.credentialsDropped", { nodes: dropped.join(", ") }) });
    return true;
  }, [store, t, typesByName, credentials]);

  const lastOutput = useCallback((name: string): Item[] | undefined => {
    const runs = run.detail?.runData?.[name];
    return runs?.[runs.length - 1]?.data?.main?.[0] ?? undefined;
  }, [run.detail]);

  const togglePin = useCallback((name: string) => {
    const pinned = store.getSnapshot().workflow.pinData?.[name];
    const items = pinned ? undefined : lastOutput(name);
    if (!pinned && !items) {
      setBanner({ kind: "info", text: t("workflows.editor.nothingToPin") });
      return;
    }
    store.apply("pin", (draft) => ops.setPinData(draft, name, items));
  }, [store, lastOutput, t]);

  const toggleDisabled = useCallback((names: string[]) => {
    if (!names.length) return;
    store.apply("toggleDisabled", (draft) => {
      const allDisabled = names.every((name) => draft.nodes.find((node) => node.name === name)?.disabled);
      return names.reduce((next, name) => ops.updateNode(next, name, { disabled: allDisabled ? undefined : true }), draft);
    });
  }, [store]);

  const removeNames = useCallback((names: string[]) => {
    if (names.length) store.apply("removeNodes", (draft) => ops.removeNodes(draft, names), { selection: [] });
  }, [store]);

  const duplicate = useCallback((names: string[]) => {
    if (!names.length) return;
    const fragment = copyFragment(store.getSnapshot().workflow, names);
    pasteText(JSON.stringify(fragment), undefined);
  }, [store, pasteText]);

  const addSticky = useCallback((at?: [number, number]) => {
    const sticky = typesByName.get("core.stickyNote");
    if (sticky) addNodeOfType(sticky, { mode: "all", at: at ?? viewportCenter() });
  }, [typesByName, addNodeOfType, viewportCenter]);

  const doTidyUp = useCallback(() => {
    store.apply("tidyUp", (draft) => tidyUp(draft, boxOf));
    window.setTimeout(() => flow.current?.fitView({ maxZoom: 1, padding: 0.25, duration: 200 }), 50);
  }, [store, boxOf]);

  const moveSelection = useCallback((direction: "left" | "right" | "up" | "down") => {
    const current = store.getSnapshot();
    const from = current.selection[0];
    const nodes = current.workflow.nodes.filter((node) => node.type !== "core.stickyNote");
    if (!from) {
      const first = [...nodes].sort(compareByPosition)[0];
      if (first) store.select([first.name]);
      return;
    }
    const graph = buildGraph(current.workflow);
    let next: string | undefined;
    if (direction === "right") next = (graph.children.get(from) ?? []).map((edge) => graph.nodes.get(edge.node)!).sort(compareByPosition)[0]?.name;
    else if (direction === "left") next = (graph.parents.get(from) ?? []).map((edge) => graph.nodes.get(edge.node)!).sort(compareByPosition)[0]?.name;
    else {
      const self = graph.nodes.get(from);
      if (!self) return;
      const parent = (graph.parents.get(from) ?? [])[0]?.node;
      const siblings = parent
        ? (graph.children.get(parent) ?? []).map((edge) => graph.nodes.get(edge.node)!).filter(Boolean)
        : nodes.filter((node) => node.position[0] === self.position[0]);
      const sorted = [...new Set(siblings)].sort((left, right) => left.position[1] - right.position[1]);
      const index = sorted.findIndex((node) => node.name === from);
      next = sorted[direction === "up" ? index - 1 : index + 1]?.name;
    }
    if (next) {
      store.select([next]);
      const node = current.workflow.nodes.find((entry) => entry.name === next);
      if (node && flow.current) {
        const box = boxOf(node.name);
        flow.current.setCenter(node.position[0] + box.width / 2, node.position[1] + box.height / 2, { zoom: flow.current.getZoom(), duration: 150 });
      }
    }
  }, [store, boxOf]);

  const runAction = useCallback((action: EditorAction) => {
    const current = store.getSnapshot();
    const first = current.selection[0];
    // The canvas is read-only while a proposal is shown (10 §4).
    if ((proposal || versionView) && !["zoomFit", "zoomReset", "zoomIn", "zoomOut", "escape", "help", "builder", "save"].includes(action)) return;
    switch (action) {
      case "openCreator": if (!mobile) setCreator({ mode: current.workflow.nodes.some((node) => typesByName.get(node.type)?.isTrigger) ? "action" : "trigger" }); break;
      case "executeWorkflow": void startRun(); break;
      case "executeStep": if (first) void startRun(first); break;
      case "save": void save(); break;
      case "openNdv": if (first) setNdv(first); break;
      case "rename": if (first) setRename(first); break;
      case "toggleDisabled": toggleDisabled(current.selection); break;
      case "togglePin": if (first) togglePin(first); break;
      case "addSticky": addSticky(pointer.current ?? undefined); break;
      case "selectAll": store.select(current.workflow.nodes.map((node) => node.name)); break;
      case "duplicate": duplicate(current.selection); break;
      case "undo": store.undo(); break;
      case "redo": store.redo(); break;
      case "delete": removeNames(current.selection); break;
      case "zoomFit": flow.current?.fitView({ maxZoom: 1, padding: 0.25, duration: 200 }); break;
      case "zoomReset": flow.current?.zoomTo(1, { duration: 200 }); break;
      case "zoomIn": flow.current?.zoomIn({ duration: 150 }); break;
      case "zoomOut": flow.current?.zoomOut({ duration: 150 }); break;
      case "tidyUp": doTidyUp(); break;
      case "selectLeft": moveSelection("left"); break;
      case "selectRight": moveSelection("right"); break;
      case "selectUp": moveSelection("up"); break;
      case "selectDown": moveSelection("down"); break;
      case "escape":
        if (menu) setMenu(null);
        else if (creator) setCreator(null);
        else if (help) setHelp(false);
        else store.select([]);
        break;
      case "help": setHelp(true); break;
      case "builder": setBuilderOpen((value) => !value); break;
      default: break;
    }
  }, [store, mobile, typesByName, startRun, save, toggleDisabled, togglePin, addSticky, duplicate, removeNames, doTidyUp, moveSelection, menu, creator, help, proposal, versionView]);

  // Keyboard: only on the Editor tab and while no modal of its own is open (the NDV handles Esc).
  useEffect(() => {
    if (tab !== "editor") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const typing = isTypingTarget(event.target);
      const action = editorActionFor(event, typing);
      if (!action) return;
      if (action === "copy" || action === "cut" || action === "paste") return; // native clipboard events below
      if ((ndv || rename) && action !== "save" && action !== "executeWorkflow") return;
      if (creator && action !== "save" && action !== "executeWorkflow" && action !== "escape") return;
      event.preventDefault();
      runAction(action);
    };
    const onCopy = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target) || ndv) return;
      const names = store.getSnapshot().selection;
      if (!names.length) return;
      const text = JSON.stringify(copyFragment(store.getSnapshot().workflow, names), null, 2);
      memoryClipboard = text;
      event.clipboardData?.setData("text/plain", text);
      event.preventDefault();
      if (event.type === "cut") removeNames(names);
    };
    const onPaste = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target) || ndv || mobile) return;
      if (pasteText(event.clipboardData?.getData("text/plain") ?? memoryClipboard)) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCopy);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCopy);
      document.removeEventListener("paste", onPaste);
    };
  }, [tab, ndv, rename, creator, runAction, store, removeNames, pasteText, mobile]);

  const actions = useMemo<CanvasNodeActions>(() => ({
    // In a preview (builder proposal, old version) a node opens read-only, with its previous values.
    open: (name) => {
      if (previewing.current) setPreviewNdv(name);
      else setNdv(name);
    },
    addFromOutput: (name, output) => setCreator({ mode: "action", from: { node: name, output } }),
    addSubNode: (name, port) => setCreator({ mode: "action", subnode: { agent: name, port } }),
    executeStep: (name) => void startRun(name),
    toggleDisabled: (name) => toggleDisabled([name]),
    remove: (name) => removeNames([name]),
    menu: (name, at) => {
      if (previewing.current) return;
      if (!store.getSnapshot().selection.includes(name)) store.select([name]);
      setMenu({ kind: "node", name, x: at.x, y: at.y });
    },
    resizeSticky: (name, size) => store.apply("updateParameters", (draft) => {
      const node = draft.nodes.find((entry) => entry.name === name);
      return node ? ops.updateNode(draft, name, { parameters: { ...node.parameters, width: size.width, height: size.height } }) : draft;
    }),
  }), [startRun, toggleDisabled, removeNames, store]);

  const ndvNode = ndv ? workflow.nodes.find((node) => node.name === ndv) : undefined;
  const previewNode = previewNdv && preview ? preview.workflow.nodes.find((node) => node.name === previewNdv) : undefined;
  useEffect(() => {
    if (!preview) setPreviewNdv(null);
  }, [preview]);
  const ndvWebhook = useMemo<WebhookInfo | undefined>(() => {
    if (!ndvNode || !typesByName.get(ndvNode.type)?.isWebhook) return undefined;
    const rawPath = typeof ndvNode.parameters.path === "string" ? ndvNode.parameters.path.trim() : "";
    // [agentic-fork] P6: a chat lives at /chat/<webhook id>, a form at /form/<path>.
    const chat = ndvNode.type === "pi.chatTrigger";
    const form = ndvNode.type === "pi.formTrigger";
    const path = ((chat ? "" : rawPath) || ndvNode.webhookId || ndvNode.id).split("/").filter(Boolean).join("/");
    const raw = ndvNode.parameters.httpMethod;
    const methods = chat || form ? ["GET", "POST"] : (Array.isArray(raw) ? raw : [raw ?? "POST"]).map((method) => String(method).toUpperCase());
    const prefix = chat ? "chat" : form ? "form" : "webhook";
    return {
      path,
      methods: methods.length ? methods : ["POST"],
      baseUrl: webhookBase,
      testUrl: `${webhookBase}/${prefix}-test/${path}`,
      productionUrl: `${webhookBase}/${prefix}/${path}`,
      ...(chat || form ? { hosted: true } : {}),
      active: activation.active,
      ...(listening && listening.node === ndvNode.name ? { listening: { url: listening.url, expiresAt: listening.expiresAt } } : {}),
      onListen: () => void listen(ndvNode.name),
      onStop: stopListening,
    };
  }, [ndvNode, typesByName, webhookBase, activation.active, listening, listen, stopListening]);
  const empty = workflow.nodes.filter((node) => node.type !== "core.stickyNote").length === 0;

  const setTab = (next: "editor" | "executions" | "evaluations") => {
    if (next === tab) return;
    navigate(next === "editor" ? `/workflows/${encodeURIComponent(workflow.id)}` : `/workflows/${encodeURIComponent(workflow.id)}/${next}`, { withinEditor: true });
  };

  const commitName = (name: string) => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== workflow.name) store.apply("workflowMeta", (draft) => ({ ...draft, name: trimmed }));
  };

  return (
    <div className="wf-editor">
      <header className="wf-editor-head">
        <button type="button" className="wf-icon-btn" onClick={() => navigate("/workflows")} aria-label={t("workflows.back")}><WfIcon name="back" size={18} /></button>
        <input
          key={workflow.name}
          className="wf-title-input"
          defaultValue={workflow.name}
          aria-label={t("workflows.editor.name")}
          onBlur={(event) => commitName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") (event.target as HTMLInputElement).blur();
            if (event.key === "Escape") {
              (event.target as HTMLInputElement).value = workflow.name;
              (event.target as HTMLInputElement).blur();
            }
          }}
        />
        <span className="wf-tags">
          {workflow.tags.map((tag) => (
            <span key={tag} className="wf-tag">
              {tag}
              <button type="button" className="wf-tag-x" aria-label={t("workflows.editor.removeTag", { tag })} onClick={() => store.apply("workflowMeta", (draft) => ({ ...draft, tags: draft.tags.filter((entry) => entry !== tag) }))}>×</button>
            </span>
          ))}
          {tagDraft === null ? (
            <button type="button" className="wf-tag wf-tag-add" onClick={() => setTagDraft("")} aria-label={t("workflows.editor.addTag")}>+</button>
          ) : (
            <input
              className="wf-input wf-tag-input"
              autoFocus
              value={tagDraft}
              aria-label={t("workflows.editor.addTag")}
              onChange={(event) => setTagDraft(event.target.value)}
              onBlur={() => {
                const tag = tagDraft.trim();
                if (tag && !workflow.tags.includes(tag)) store.apply("workflowMeta", (draft) => ({ ...draft, tags: [...draft.tags, tag] }));
                setTagDraft(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                if (event.key === "Escape") setTagDraft(null);
              }}
            />
          )}
        </span>
        <span className="wf-spacer" />
        <div className="wf-seg wf-editor-tabs" role="tablist" aria-label={t("workflows.editor.tabs")}>
          <button type="button" role="tab" aria-selected={tab === "editor"} className={tab === "editor" ? "is-on" : ""} onClick={() => setTab("editor")}>{t("workflows.editor.tabEditor")}</button>
          <button type="button" role="tab" aria-selected={tab === "executions"} className={tab === "executions" ? "is-on" : ""} onClick={() => setTab("executions")}>{t("workflows.editor.tabExecutions")}</button>
          <button type="button" role="tab" aria-selected={tab === "evaluations"} className={tab === "evaluations" ? "is-on" : ""} onClick={() => setTab("evaluations")}>{t("workflows.editor.tabEvaluations")}</button>
        </div>
        <span className="wf-spacer" />
        {dirty && <span className="wf-dirty" role="status">{t("workflows.editor.unsaved")}</span>}
        <button type="button" className={`wf-btn wf-btn-ghost wf-builder-toggle${builderOpen ? " is-on" : ""}`} aria-pressed={builderOpen} onClick={() => setBuilderOpen((value) => !value)} title="Ctrl+I">
          <WfIcon name="sparkles" size={15} /> <span className="wf-hide-narrow">{t("workflows.builder.title")}</span>
        </button>
        <ActiveToggle active={activation.active} disabled={manager?.status === "passive"} onToggle={toggleActive} />
        <button type="button" className="wf-btn wf-btn-primary" disabled={!dirty || saving} onClick={() => void save()} title="Ctrl+S">
          {saving ? <Spinner size={14} /> : null}
          {dirty ? t("workflows.save") : t("workflows.saved")}
        </button>
        <span className="wf-menu-anchor">
          <button type="button" className="wf-icon-btn" aria-haspopup="menu" aria-expanded={headMenu} aria-label={t("workflows.editor.more")} onClick={() => setHeadMenu((value) => !value)}>
            <WfIcon name="more" size={18} />
          </button>
          {headMenu && (
            <span className="wf-menu wf-menu-right" role="menu" onKeyDown={(event) => event.key === "Escape" && setHeadMenu(false)}>
              <button type="button" role="menuitem" autoFocus onClick={() => {
                setHeadMenu(false);
                setSettingsOpen(true);
              }}>{t("workflows.wfSettings.title")}</button>
              <button type="button" role="menuitem" onClick={() => {
                setHeadMenu(false);
                setVersionsOpen(true);
              }}>{t("workflows.versions.title")}</button>
              <button type="button" role="menuitem" onClick={() => {
                setHeadMenu(false);
                const blob = new Blob([`${JSON.stringify(store.getSnapshot().workflow, null, 2)}\n`], { type: "application/json" });
                const link = document.createElement("a");
                link.href = URL.createObjectURL(blob);
                link.download = `${(workflow.name || "workflow").replace(/[^\w.-]+/g, "_")}.json`;
                link.click();
                window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
              }}>{t("workflows.editor.export")}</button>
            </span>
          )}
        </span>
      </header>

      {manager?.status === "passive" && (
        <div className="wf-banner wf-banner-warning" role="status">{t("workflows.manager.passive", { pid: manager.lockOwnerPid ?? "?" })}</div>
      )}
      {activation.active && activation.error && !banner && (
        <div className="wf-banner wf-banner-error" role="alert">{t("workflows.active.reactivateFailed", { message: activation.error })}</div>
      )}
      {settingsOpen && (
        <WorkflowSettingsDialog workflowId={workflow.id} settings={workflow.settings} onClose={() => setSettingsOpen(false)} onApply={(settings) => {
          store.apply("workflowMeta", (draft) => ({ ...draft, settings }));
          setSettingsOpen(false);
        }} />
      )}

      {banner && (
        <div className={`wf-banner wf-banner-${banner.kind === "error" ? "error" : banner.kind === "info" ? "info" : "warning"}`} role={banner.kind === "error" ? "alert" : "status"}>
          <span>{banner.text}</span>
          <span className="wf-spacer" />
          {(banner.kind === "conflict" || banner.kind === "external") && (
            <>
              <button type="button" className="wf-btn wf-btn-sm" onClick={() => void reloadFromServer()}>{t("workflows.editor.reload")}</button>
              <button type="button" className="wf-btn wf-btn-sm wf-btn-ghost" onClick={() => void keepMine(banner.versionId)}>{t("workflows.editor.keepMine")}</button>
            </>
          )}
          <button type="button" className="wf-icon-btn" aria-label={t("workflows.close")} onClick={() => setBanner(null)}><WfIcon name="x" size={14} /></button>
        </div>
      )}

      {tab === "evaluations" ? (
        <EvaluationsPanel workflowId={workflow.id} hasTrigger={workflow.nodes.some((node) => node.type === "pi.evaluationTrigger" && !node.disabled)} unsaved={dirty} onOpenExecution={(executionId) => navigate(`/workflows/${encodeURIComponent(workflow.id)}/executions/${encodeURIComponent(executionId)}`, { withinEditor: true })} />
      ) : tab === "executions" ? (
        <div className="wf-editor-executions">
          <div className="wf-editor-exec-list">
            <ExecutionsList
              workflowId={workflow.id}
              compact
              {...(executionId ? { selectedId: executionId } : {})}
              onOpen={(execution) => navigate(`/workflows/${encodeURIComponent(workflow.id)}/executions/${encodeURIComponent(execution.id)}`, { withinEditor: true })}
              onNewest={(execution) => navigate(`/workflows/${encodeURIComponent(workflow.id)}/executions/${encodeURIComponent(execution.id)}`, { replace: true, withinEditor: true })}
            />
          </div>
          <div className="wf-editor-exec-detail">
            {executionId ? (
              <ExecutionDetail key={executionId} executionId={executionId} onDeleted={() => navigate(`/workflows/${encodeURIComponent(workflow.id)}/executions`, { withinEditor: true })} />
            ) : (
              <p className="wf-muted wf-data-empty">{t("workflows.exec.pick")}</p>
            )}
          </div>
        </div>
      ) : (
        <div className="wf-editor-body">
          <div
            className="wf-canvas-host"
            ref={hostRef}
            onPointerMove={(event) => {
              if (!flow.current) return;
              const point = flow.current.screenToFlowPosition({ x: event.clientX, y: event.clientY });
              pointer.current = [point.x, point.y];
            }}
          >
            {versionView && (
              <div className="wf-proposal wf-version-bar" role="region" aria-label={t("workflows.versions.viewing")}>
                <div className="wf-proposal-head">
                  <WfIcon name="history" size={16} />
                  <p className="wf-proposal-summary">{t("workflows.versions.viewing")}</p>
                  <span className="wf-spacer" />
                  <button type="button" className="wf-btn wf-btn-sm" onClick={() => {
                    setVersionView(null);
                    setVersionBase(null);
                  }}>{t("workflows.versions.back")}</button>
                  <button type="button" className="wf-btn wf-btn-primary wf-btn-sm" onClick={() => void restoreVersion()}>{t("workflows.versions.restore")}</button>
                </div>
              </div>
            )}
            {proposal && !versionView && <ProposalBar key={proposal.id} proposal={proposal} current={workflow} busy={proposalBusy} onAccept={(names) => void acceptProposal(names)} onReject={() => void rejectProposal()} />}
            <WorkflowCanvas
              agentCatalog={agentCatalog}
              workflow={preview?.workflow ?? workflow}
              {...(preview ? { preview: { nodes: preview.nodes, edges: preview.edges }, readOnly: true } : {})}
              types={typesByName}
              run={run.view}
              issues={issues}
              serverPorts={serverPorts}
              selection={selection}
              actions={actions}
              onInit={(instance) => {
                flow.current = instance;
              }}
              onSelect={(names) => store.select(names)}
              onMove={(positions) => store.apply("moveNodes", (draft) => ops.moveNodes(draft, positions))}
              onConnect={(input) => store.apply("connect", (draft) => ops.connect(draft, input))}
              onDisconnect={(input) => store.apply("disconnect", (draft) => ops.disconnect(draft, input))}
              onInsertOnEdge={(edge) => setCreator({ mode: "action", edge })}
              onPaneMenu={(at) => {
                if (proposal || versionView) return;
                const point = flow.current?.screenToFlowPosition(at) ?? { x: 0, y: 0 };
                setMenu({ kind: "pane", x: at.x, y: at.y, flow: [point.x, point.y] });
              }}
            />
            {empty && !mobile && !proposal && (
              <div className="wf-empty-canvas">
                <button type="button" className="wf-add-first" onClick={() => setCreator({ mode: "trigger" })}>
                  <WfIcon name="plus" size={28} />
                  <span>{t("workflows.editor.addFirst")}</span>
                </button>
                {!builderSession && (
                  <div className="wf-empty-builder">
                    <span className="wf-muted">{t("workflows.builder.orDescribe")}</span>
                    <BuilderPrompt busy={builderBusy} onSend={(message) => void sendToBuilder(message)} examples />
                  </div>
                )}
              </div>
            )}
            {mobile && <p className="wf-mobile-hint">{t("workflows.editor.mobileHint")}</p>}
            <footer className="wf-canvas-footer">
              <div className="wf-canvas-tools" role="toolbar" aria-label={t("workflows.editor.canvasTools")}>
                <button type="button" className="wf-icon-btn" onClick={() => runAction("zoomFit")} title={`${t("workflows.editor.zoomFit")} (1)`} aria-label={t("workflows.editor.zoomFit")}><WfIcon name="fit" size={16} /></button>
                <button type="button" className="wf-icon-btn" onClick={() => runAction("zoomIn")} title={`${t("workflows.editor.zoomIn")} (+)`} aria-label={t("workflows.editor.zoomIn")}><WfIcon name="plus" size={16} /></button>
                <button type="button" className="wf-icon-btn" onClick={() => runAction("zoomOut")} title={`${t("workflows.editor.zoomOut")} (-)`} aria-label={t("workflows.editor.zoomOut")}><WfIcon name="minus" size={16} /></button>
                <button type="button" className="wf-icon-btn" onClick={() => runAction("zoomReset")} title={`${t("workflows.editor.zoomReset")} (0)`} aria-label={t("workflows.editor.zoomReset")}><WfIcon name="zoom-reset" size={16} /></button>
                {!mobile && (
                  <>
                    <button type="button" className="wf-icon-btn" onClick={doTidyUp} title={`${t("workflows.editor.tidyUp")} (Shift+Alt+T)`} aria-label={t("workflows.editor.tidyUp")}><WfIcon name="workflow" size={16} /></button>
                    <button type="button" className="wf-icon-btn" onClick={() => store.undo()} disabled={!state.canUndo} title={`${t("workflows.editor.undo")} (Ctrl+Z)`} aria-label={t("workflows.editor.undo")}><WfIcon name="undo" size={16} /></button>
                    <button type="button" className="wf-icon-btn" onClick={() => store.redo()} disabled={!state.canRedo} title={`${t("workflows.editor.redo")} (Ctrl+Shift+Z)`} aria-label={t("workflows.editor.redo")}><WfIcon name="redo" size={16} /></button>
                    <button type="button" className="wf-icon-btn" onClick={() => setHelp(true)} title={`${t("workflows.editor.shortcuts")} (?)`} aria-label={t("workflows.editor.shortcuts")}>?</button>
                  </>
                )}
              </div>
              <div className="wf-execute">
                {triggers.length > 1 && (
                  <select className="wf-input wf-input-narrow" value={trigger || triggers[0].name} onChange={(event) => setTrigger(event.target.value)} aria-label={t("workflows.editor.trigger")}>
                    {triggers.map((node) => <option key={node.id} value={node.name}>{node.name}</option>)}
                  </select>
                )}
                {running ? (
                  <button type="button" className="wf-btn wf-btn-lg" onClick={() => void stopRun()}>
                    <Spinner size={16} /> {t("workflows.editor.stop")}
                  </button>
                ) : (
                  <button type="button" className="wf-btn wf-btn-primary wf-btn-lg" onClick={() => void startRun()} disabled={empty} title="Ctrl+Enter">
                    <WfIcon name="play" size={16} /> {t("workflows.editor.execute")}
                  </button>
                )}
                {run.view.status && isFinished(run.view.status) && (
                  <button type="button" className="wf-link wf-run-result" onClick={() => run.executionId && navigate(`/workflows/${encodeURIComponent(workflow.id)}/executions/${encodeURIComponent(run.executionId)}`, { withinEditor: true })}>
                    {t(`workflows.status.${run.view.status}`)}
                  </button>
                )}
              </div>
            </footer>
          </div>
          {versionsOpen && (
            <VersionsPanel workflowId={workflow.id} currentVersionId={workflow.versionId} selected={versionView?.versionId ?? null} baseId={versionBase?.versionId ?? null}
              onSelect={(versionId) => {
                if (versionId === versionBase?.versionId) setVersionBase(null);
                void showVersion(versionId);
              }}
              onBase={(versionId) => void showBase(versionId)}
              onClose={() => {
              setVersionsOpen(false);
              setVersionView(null);
              setVersionBase(null);
            }} />
          )}
          {builderOpen && (
            <BuilderPanel sessionId={builderSession} busy={builderBusy} empty={empty} onSend={(message) => void sendToBuilder(message)} onClose={() => setBuilderOpen(false)} />
          )}
          {creator && (
            <NodeCreator types={types} mode={creator.mode} profiles={profiles} {...(creator.subnode ? { subnodePort: creator.subnode.port } : {})} onClose={() => setCreator(null)} onPick={(type, preset) => addNodeOfType(type, creator, preset)} />
          )}
        </div>
      )}

      {menu && (
        <ContextMenu menu={menu} onClose={() => setMenu(null)} items={menu.kind === "node" ? [
          { label: t("workflows.menu.open"), shortcut: "Enter", run: () => setNdv(menu.name) },
          { label: t("workflows.node.executeStep"), shortcut: "Shift+Enter", run: () => void startRun(menu.name) },
          { label: t("workflows.menu.rename"), shortcut: "F2", run: () => setRename(menu.name) },
          { label: t("workflows.menu.duplicate"), shortcut: "Ctrl+D", run: () => duplicate(store.getSnapshot().selection) },
          { label: t("workflows.menu.copy"), shortcut: "Ctrl+C", run: () => writeClipboard(copyFragment(store.getSnapshot().workflow, store.getSnapshot().selection)) },
          { label: workflow.nodes.find((node) => node.name === menu.name)?.disabled ? t("workflows.node.enable") : t("workflows.node.disable"), shortcut: "D", run: () => toggleDisabled(store.getSnapshot().selection) },
          { label: workflow.pinData?.[menu.name] ? t("workflows.ndv.unpin") : t("workflows.ndv.pin"), shortcut: "P", run: () => togglePin(menu.name) },
          { label: t("workflows.node.delete"), shortcut: "Del", danger: true, run: () => removeNames(store.getSnapshot().selection) },
        ] : [
          { label: t("workflows.menu.addNode"), shortcut: "Tab", run: () => setCreator({ mode: empty ? "trigger" : "all", at: menu.flow }) },
          { label: t("workflows.menu.addSticky"), shortcut: "Shift+S", run: () => addSticky(menu.flow) },
          { label: t("workflows.menu.selectAll"), shortcut: "Ctrl+A", run: () => store.select(workflow.nodes.map((node) => node.name)) },
          { label: t("workflows.editor.tidyUp"), shortcut: "Shift+Alt+T", run: doTidyUp },
          { label: t("workflows.menu.paste"), shortcut: "Ctrl+V", run: () => {
            const fallback = () => pasteText(memoryClipboard, menu.flow);
            if (navigator.clipboard?.readText) void navigator.clipboard.readText().then((text) => pasteText(text, menu.flow) || fallback()).catch(fallback);
            else fallback();
          } },
        ]} />
      )}

      {leaving && (
        <div className="wf-modal-backdrop">
          <div className="wf-dialog" role="alertdialog" aria-modal="true" aria-labelledby="wf-leave-title" onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              leaving(false);
              setLeaving(null);
            }
          }}>
            <h2 id="wf-leave-title">{t("workflows.editor.leaveTitle")}</h2>
            <p className="wf-muted">{t("workflows.editor.confirmLeave")}</p>
            <div className="wf-row wf-dialog-actions">
              <button type="button" className="wf-btn wf-btn-ghost" onClick={() => {
                leaving(false);
                setLeaving(null);
              }}>{t("workflows.cancel")}</button>
              <span className="wf-spacer" />
              <button type="button" className="wf-btn" onClick={() => {
                leaving(true);
                setLeaving(null);
              }}>{t("workflows.editor.discard")}</button>
              <button type="button" className="wf-btn wf-btn-primary" autoFocus disabled={saving} onClick={() => {
                const resolve = leaving;
                void saveRef.current().then((saved) => {
                  resolve(saved);
                  setLeaving(null);
                });
              }}>{saving && <Spinner size={14} />} {t("workflows.save")}</button>
            </div>
          </div>
        </div>
      )}

      {previewNode && preview && (
        <NodeDetailsView
          node={previewNode}
          agentCatalog={agentCatalog}
          description={typesByName.get(previewNode.type)}
          workflow={preview.workflow}
          runData={undefined}
          issues={[]}
          readOnly
          {...(preview.nodes.get(previewNode.name) === "changed" ? { previousParameters: (versionView ? versionBase?.workflow ?? workflow : workflow).nodes.find((node) => node.id === previewNode.id || node.name === previewNode.name)?.parameters ?? {} } : {})}
          onClose={() => setPreviewNdv(null)}
        />
      )}

      {rename && (
        <RenameDialog
          name={rename}
          onClose={() => setRename(null)}
          onRename={(next) => {
            let renamed = rename;
            store.apply("rename", (draft) => {
              const result = ops.renameNode(draft, rename, next);
              renamed = result.name;
              return result.workflow;
            });
            store.select([renamed]);
            setRename(null);
          }}
        />
      )}

      {help && <ShortcutHelp onClose={() => setHelp(false)} />}

      {ndvNode && (
        <NodeDetailsView
          node={ndvNode}
          agentCatalog={agentCatalog}
          description={typesByName.get(ndvNode.type)}
          workflow={workflow}
          runData={run.detail?.runData}
          agentRuns={run.detail?.agentRuns}
          serverPorts={serverPorts}
          issues={issues}
          running={running}
          onClose={() => setNdv(null)}
          onRename={(next) => {
            let renamed = ndvNode.name;
            store.apply("rename", (draft) => {
              const result = ops.renameNode(draft, ndvNode.name, next);
              renamed = result.name;
              return result.workflow;
            });
            setNdv(renamed);
          }}
          onParameter={(name, value, key) => store.apply("updateParameters", (draft) => ops.setParameter(draft, ndvNode.name, name, value), { coalesceKey: key })}
          onSettings={(patch, key) => store.apply("updateSettings", (draft) => ops.updateNode(draft, ndvNode.name, patch), key ? { coalesceKey: key } : {})}
          onExecuteStep={() => void startRun(ndvNode.name)}
          onPin={(items) => store.apply("pin", (draft) => ops.setPinData(draft, ndvNode.name, items))}
          credentials={credentials}
          onCredential={(name, reference) => store.apply("updateSettings", (draft) => {
            const current = draft.nodes.find((entry) => entry.name === ndvNode.name)?.credentials ?? {};
            const next = { ...current };
            if (reference) next[name] = reference;
            else delete next[name];
            return ops.updateNode(draft, ndvNode.name, { credentials: Object.keys(next).length ? next : undefined });
          })}
          onCredentialsChanged={loadCredentials}
          onProfilesChanged={loadProfiles}
          {...(run.view.nodes[ndvNode.name]?.sessions ? { liveSessions: run.view.nodes[ndvNode.name]!.sessions } : {})}
          {...(ndvWebhook ? { webhook: ndvWebhook } : {})}
        />
      )}
    </div>
  );
}

function ContextMenu({ menu, items, onClose }: { menu: NonNullable<MenuState>; items: { label: string; shortcut?: string; danger?: boolean; run: () => void }[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [onClose]);
  const left = Math.min(menu.x, (typeof window !== "undefined" ? window.innerWidth : 1000) - 240);
  const top = Math.min(menu.y, (typeof window !== "undefined" ? window.innerHeight : 800) - items.length * 36 - 16);
  return (
    <div ref={ref} className="wf-menu wf-context-menu" role="menu" style={{ left, top }} onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const buttons = [...(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        const index = buttons.indexOf(document.activeElement as HTMLElement);
        buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    }}>
      {items.map((item) => (
        <button key={item.label} type="button" role="menuitem" className={item.danger ? "is-danger" : ""} onClick={() => {
          onClose();
          item.run();
        }}>
          <span>{item.label}</span>
          {item.shortcut && <kbd>{item.shortcut}</kbd>}
        </button>
      ))}
    </div>
  );
}

function RenameDialog({ name, onRename, onClose }: { name: string; onRename: (name: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState(name);
  return (
    <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form className="wf-dialog" role="dialog" aria-modal="true" aria-label={t("workflows.menu.rename")} onSubmit={(event) => {
        event.preventDefault();
        onRename(value);
      }} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}>
        <h2>{t("workflows.menu.rename")}</h2>
        <input className="wf-input" autoFocus value={value} onChange={(event) => setValue(event.target.value)} onFocus={(event) => event.target.select()} aria-label={t("workflows.ndv.name")} />
        <div className="wf-row wf-dialog-actions">
          <button type="button" className="wf-btn wf-btn-ghost" onClick={onClose}>{t("workflows.cancel")}</button>
          <button type="submit" className="wf-btn wf-btn-primary" disabled={!value.trim()}>{t("workflows.menu.rename")}</button>
        </div>
      </form>
    </div>
  );
}

function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="wf-dialog wf-help" role="dialog" aria-modal="true" aria-label={t("workflows.editor.shortcuts")} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}>
        <header className="wf-row">
          <h2>{t("workflows.editor.shortcuts")}</h2>
          <span className="wf-spacer" />
          <button type="button" className="wf-icon-btn" autoFocus onClick={onClose} aria-label={t("workflows.close")}><WfIcon name="x" size={16} /></button>
        </header>
        <table className="wf-table">
          <tbody>
            {SHORTCUT_TABLE.map(([keys, label]) => (
              <tr key={label}>
                <td><kbd>{mac ? keys.replace(/Ctrl/g, "⌘") : keys}</kbd></td>
                <td>{t(label)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

