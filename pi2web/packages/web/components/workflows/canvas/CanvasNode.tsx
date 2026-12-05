// [agentic-fork] Nodes on the canvas (09-ui.md §3.2): the square standard node, the D-shaped
// trigger, the wide Pi Agent with its sub-node ports, and the sticky note. Status is shown as
// symbol and text, never by colour alone (§12).

import { itemsLabel } from "@/lib/workflows/client/format";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { ConnectionType } from "@/lib/workflows/types";
import type { NodeTypeDescription, PortSpec } from "@/lib/workflows/node-types";
import { mainInputs, mainOutputs, outputLabel, type ResolvedPorts } from "@/lib/workflows/client/ports";
import type { NodeRunView } from "@/lib/workflows/client/run-state";
import type { Issue, WorkflowNode } from "@/lib/workflows/types";
import { MarkdownBody } from "@/components/MarkdownBody";
import { NodeTypeIcon, Spinner, WfIcon } from "../icons";

export interface CanvasNodeData extends Record<string, unknown> {
  node: WorkflowNode;
  description?: NodeTypeDescription;
  ports: ResolvedPorts;
  run?: NodeRunView;
  issues: Issue[];
  pinned: boolean;
  readOnly: boolean;
  connectedOutputs: Set<number>;
  /** Sub-node ports already at their maximum (no "+"). */
  fullSubPorts?: Set<string>;
  /** An agent node's profile, its colour and the model it runs (06 §13). */
  agent?: { profile?: string; color?: string; model?: string };
  /** The node's part in the builder's proposal (10 §4). */
  preview?: "added" | "changed" | "removed";
  actions: CanvasNodeActions;
}

export interface CanvasNodeActions {
  open(name: string): void;
  addFromOutput(name: string, outputIndex: number): void;
  executeStep(name: string): void;
  toggleDisabled(name: string): void;
  remove(name: string): void;
  menu(name: string, at: { x: number; y: number }): void;
  resizeSticky(name: string, size: { width: number; height: number }): void;
  /** "+" on an agent's sub-node port: the Node Creator with the matching sub-nodes. */
  addSubNode?(name: string, port: ConnectionType): void;
}

/** A profile colour as CSS, or undefined (never arbitrary text in a style). */
export function safeColor(value: string | undefined): string | undefined {
  return value && /^#[0-9a-f]{3,8}$/i.test(value.trim()) ? value.trim() : undefined;
}

export type WfFlowNode = Node<CanvasNodeData, "wfNode" | "wfSticky">;

export const NODE_SIZE = { width: 100, height: 100 };
/** Wide enough for its eight sub-node ports with their short labels (06 §13). */
export const AGENT_SIZE = { width: 400, height: 100 };

export function nodeBox(node: Pick<WorkflowNode, "type" | "parameters">, description?: NodeTypeDescription): { width: number; height: number } {
  if (node.type === "core.stickyNote") return { width: Number(node.parameters.width) || 240, height: Number(node.parameters.height) || 160 };
  if (description?.group.includes("agent")) return AGENT_SIZE;
  if (description?.group.includes("subnode")) return { width: 70, height: 70 };
  return NODE_SIZE;
}

function spread(index: number, count: number): string {
  return `${((index + 1) / (count + 1)) * 100}%`;
}

const SUB_PORT_LABEL: Record<string, string> = {
  ai_model: "Model",
  ai_subagent: "Subagents",
  ai_skills: "Skills",
  ai_mcp: "MCP",
  ai_tools: "Tools",
  ai_tool: "Flows",
  ai_memory: "Memory",
  ai_outputParser: "Output",
};

function StatusBadge({ run, issues, pinned }: { run?: NodeRunView; issues: Issue[]; pinned: boolean }) {
  const { t } = useI18n();
  const errors = issues.filter((issue) => issue.severity === "error");
  if (run?.status === "running") return <span className="wf-node-status is-running"><Spinner size={14} label={t("workflows.status.running")} /></span>;
  if (run?.status === "error") return <span className="wf-node-status is-error" title={run.error?.message}><WfIcon name="alert" size={14} label={t("workflows.status.error")} /></span>;
  if (run?.status === "success") {
    const total = run.itemCounts.reduce((sum, count) => sum + count, 0);
    return (
      <span className="wf-node-status is-success" title={itemsLabel(t, total)}>
        <WfIcon name="check" size={14} label={t("workflows.status.success")} />
        {total > 0 && <span className="wf-node-count">{total}</span>}
      </span>
    );
  }
  if (errors.length || issues.length) {
    return (
      <span className={`wf-node-status ${errors.length ? "is-error" : "is-warning"}`} title={issues.map((issue) => issue.message).join("\n")}>
        <WfIcon name="alert" size={14} label={t("workflows.status.issues")} />
      </span>
    );
  }
  if (pinned) return <span className="wf-node-status is-pinned"><WfIcon name="pin" size={13} label={t("workflows.ndv.pinned")} /></span>;
  return null;
}

function Toolbar({ name, data }: { name: string; data: CanvasNodeData }) {
  const { t } = useI18n();
  const { actions } = data;
  return (
    <div className="wf-node-toolbar nodrag" role="toolbar" aria-label={t("workflows.node.toolbar")}>
      <button type="button" className="wf-icon-btn" title={t("workflows.node.executeStep")} aria-label={t("workflows.node.executeStep")} onClick={() => actions.executeStep(name)}>
        <WfIcon name="play" size={14} />
      </button>
      <button type="button" className="wf-icon-btn" title={data.node.disabled ? t("workflows.node.enable") : t("workflows.node.disable")} aria-label={data.node.disabled ? t("workflows.node.enable") : t("workflows.node.disable")} onClick={() => actions.toggleDisabled(name)}>
        <WfIcon name="power" size={14} />
      </button>
      <button type="button" className="wf-icon-btn" title={t("workflows.node.delete")} aria-label={t("workflows.node.delete")} onClick={() => actions.remove(name)}>
        <WfIcon name="trash" size={14} />
      </button>
      <button type="button" className="wf-icon-btn" title={t("workflows.node.more")} aria-label={t("workflows.node.more")} onClick={(event) => actions.menu(name, { x: event.clientX, y: event.clientY })}>
        <WfIcon name="more" size={14} />
      </button>
    </div>
  );
}

function OutputHandles({ data, ports }: { data: CanvasNodeData; ports: ResolvedPorts }) {
  const { t } = useI18n();
  const outputs = mainOutputs(ports);
  return (
    <>
      {outputs.map((port, index) => {
        const label = outputLabel(ports, index);
        const top = spread(index, outputs.length);
        const free = !data.connectedOutputs.has(index);
        return (
          <div key={`out-${index}`}>
            <Handle type="source" position={Position.Right} id={`out-main-${index}`} style={{ top }} className={`wf-handle${port.displayName === "Error" ? " is-error-port" : ""}`} isConnectable={!data.readOnly} />
            {label && <span className={`wf-port-label is-out${port.displayName === "Error" ? " is-error-port" : ""}`} style={{ top }}>{label}</span>}
            {free && !data.readOnly && (
              <button
                type="button"
                className="wf-port-add nodrag"
                style={{ top }}
                aria-label={t("workflows.node.addAfter", { output: label ?? "" })}
                title={t("workflows.node.addAfter", { output: label ?? "" })}
                onClick={(event) => {
                  event.stopPropagation();
                  data.actions.addFromOutput(data.node.name, index);
                }}
              >
                <WfIcon name="plus" size={12} />
              </button>
            )}
          </div>
        );
      })}
    </>
  );
}

function InputHandles({ ports, readOnly, data }: { ports: ResolvedPorts; readOnly: boolean; data: CanvasNodeData }) {
  const { t } = useI18n();
  const inputs = mainInputs(ports);
  const sub = ports.inputs.filter((port) => port.type !== "main");
  return (
    <>
      {inputs.map((port, index) => (
        <div key={`in-${index}`}>
          <Handle type="target" position={Position.Left} id={`in-main-${index}`} style={{ top: spread(index, inputs.length) }} className="wf-handle" isConnectable={!readOnly} />
          {inputs.length > 1 && port.displayName && <span className="wf-port-label is-in" style={{ top: spread(index, inputs.length) }}>{port.displayName}</span>}
        </div>
      ))}
      {sub.map((port: PortSpec, index) => (
        <div key={`sub-${port.type}`}>
          <Handle type="target" position={Position.Bottom} id={`in-${port.type}-0`} style={{ left: spread(index, sub.length) }} className="wf-handle is-diamond" isConnectable={!readOnly} />
          <span className={`wf-port-label is-sub${index % 2 ? " is-low" : ""}`} style={{ left: spread(index, sub.length) }} title={port.displayName ?? SUB_PORT_LABEL[port.type] ?? port.type}>{SUB_PORT_LABEL[port.type] ?? port.displayName ?? port.type}</span>
          {!readOnly && data.actions.addSubNode && !data.fullSubPorts?.has(port.type) && (
            <button
              type="button"
              className="wf-port-add is-sub nodrag"
              style={{ left: spread(index, sub.length) }}
              aria-label={t("workflows.node.addSub", { port: port.displayName ?? SUB_PORT_LABEL[port.type] ?? port.type })}
              title={t("workflows.node.addSub", { port: port.displayName ?? SUB_PORT_LABEL[port.type] ?? port.type })}
              onClick={(event) => {
                event.stopPropagation();
                data.actions.addSubNode?.(data.node.name, port.type);
              }}
            >
              <WfIcon name="plus" size={12} />
            </button>
          )}
        </div>
      ))}
    </>
  );
}

function CanvasNodeView({ data, selected }: NodeProps<WfFlowNode>) {
  const { t } = useI18n();
  const { node, description, ports, run, issues } = data;
  const isTrigger = description?.isTrigger ?? false;
  const isAgent = description?.group.includes("agent") ?? false;
  const isSub = description?.group.includes("subnode") ?? false;
  const subtitle = isAgent
    ? [data.agent?.profile, data.agent?.model].filter(Boolean).join(" · ") || undefined
    : undefined;
  const statusText = run ? t(`workflows.status.${run.status}`) : issues.length ? t("workflows.status.issues") : "";
  const classes = [
    "wf-node",
    isTrigger ? "is-trigger" : "",
    isAgent ? "is-agent" : "",
    isSub ? "is-sub" : "",
    selected ? "is-selected" : "",
    node.disabled ? "is-disabled" : "",
    run ? `run-${run.status}` : "",
    !description ? "is-unknown" : "",
    data.preview ? `is-preview-${data.preview}` : "",
  ].filter(Boolean).join(" ");
  return (
    // Read-only canvases (phone, executions, a builder preview) open a node with one tap (09 §10).
    <div className="wf-node-wrap" onClick={() => data.readOnly && data.actions.open(node.name)} onDoubleClick={() => data.actions.open(node.name)} onContextMenu={(event) => {
      event.preventDefault();
      data.actions.menu(node.name, { x: event.clientX, y: event.clientY });
    }}>
      {!data.readOnly && <Toolbar name={node.name} data={data} />}
      <div
        className={classes}
        style={isAgent ? { width: AGENT_SIZE.width, height: AGENT_SIZE.height } : isSub ? { width: 70, height: 70 } : { width: NODE_SIZE.width, height: NODE_SIZE.height }}
        role="group"
        aria-label={`${node.name}, ${description?.displayName ?? node.type}${statusText ? `, ${statusText}` : ""}${node.disabled ? `, ${t("workflows.node.disabled")}` : ""}`}
      >
        {isAgent && <span className="wf-node-bar" aria-hidden="true" style={safeColor(data.agent?.color) ? { background: safeColor(data.agent?.color) } : undefined} />}
        <NodeTypeIcon icon={description?.icon} size={isAgent ? 32 : 40} className="wf-node-icon" />
        {isAgent && (
          <span className="wf-agent-text">
            <span className="wf-agent-name">{node.name}</span>
            <span className="wf-agent-sub">{subtitle ?? t("workflows.node.defaultModel")}</span>
          </span>
        )}
        {isTrigger && <span className="wf-trigger-mark" aria-hidden="true"><WfIcon name="bolt" size={12} /></span>}
        {data.preview && <span className={`wf-preview-badge is-${data.preview}`}>{t(`workflows.builder.badge.${data.preview}`)}</span>}
        <StatusBadge run={run} issues={issues} pinned={data.pinned} />
        {data.pinned && run?.status === "success" && <span className="wf-node-pin" aria-hidden="true"><WfIcon name="pin" size={12} /></span>}
        {node.notes && !node.notesInFlow && <span className="wf-node-note" title={node.notes}><WfIcon name="note" size={12} label={t("workflows.settings.notes")} /></span>}
        <InputHandles ports={ports} readOnly={data.readOnly} data={data} />
        {isSub && <Handle type="source" position={Position.Top} id={`out-${ports.outputs[0]?.type ?? "ai_tool"}-0`} className="wf-handle is-diamond" isConnectable={!data.readOnly} />}
        {!isSub && <OutputHandles data={data} ports={ports} />}
      </div>
      {!isAgent && <span className="wf-node-label">{node.name}</span>}
      {node.notes && node.notesInFlow && <span className="wf-node-flownote">{node.notes}</span>}
    </div>
  );
}

function StickyView({ data, selected }: NodeProps<WfFlowNode>) {
  const { node } = data;
  const color = Math.min(7, Math.max(1, Number(node.parameters.color) || 1));
  const width = Number(node.parameters.width) || 240;
  const height = Number(node.parameters.height) || 160;
  const content = typeof node.parameters.content === "string" ? node.parameters.content : "";
  return (
    <div
      className={`wf-sticky wf-sticky-c${color}${selected ? " is-selected" : ""}`}
      style={{ width, height }}
      onDoubleClick={() => data.actions.open(node.name)}
      onContextMenu={(event) => {
        event.preventDefault();
        data.actions.menu(node.name, { x: event.clientX, y: event.clientY });
      }}
    >
      <div className="wf-sticky-body"><MarkdownBody>{content}</MarkdownBody></div>
      {!data.readOnly && (
        <span
          className="wf-sticky-resize nodrag"
          aria-hidden="true"
          onPointerDown={(event) => {
            event.stopPropagation();
            const startX = event.clientX;
            const startY = event.clientY;
            const target = event.currentTarget;
            target.setPointerCapture(event.pointerId);
            const zoom = (target.closest(".react-flow__viewport") as HTMLElement | null)?.style.transform.match(/scale\(([^)]+)\)/)?.[1];
            const scale = Number(zoom) || 1;
            const up = (end: PointerEvent) => {
              target.removeEventListener("pointerup", up);
              data.actions.resizeSticky(node.name, {
                width: Math.max(120, Math.round((width + (end.clientX - startX) / scale) / 20) * 20),
                height: Math.max(80, Math.round((height + (end.clientY - startY) / scale) / 20) * 20),
              });
            };
            target.addEventListener("pointerup", up);
          }}
        />
      )}
    </div>
  );
}

export const CanvasNode = memo(CanvasNodeView);
export const StickyNode = memo(StickyView);
