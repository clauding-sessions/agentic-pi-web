// [agentic-fork] The canvas (09-ui.md §3.2) on @xyflow/react. The workflow is the truth: nodes and
// edges are derived from it, React Flow keeps only transient drag positions, and every change goes
// back through the callbacks (the editor turns them into undo steps). Read-only for executions.

import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  applyNodeChanges,
  type Connection as FlowConnection,
  type NodeChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import { resolveNodePorts, type ServerPorts } from "@/lib/workflows/client/ports";
import { edgeItemCount, type RunView } from "@/lib/workflows/client/run-state";
import type { ConnectInput } from "@/lib/workflows/client/editor-ops";
import type { ConnectionType, Issue, WorkflowFile } from "@/lib/workflows/types";
import { entryOf } from "@pi2web/shared/map-entry";
import { CanvasEdge, type WfFlowEdge } from "./CanvasEdge";
import { CanvasNode, type CanvasNodeActions, StickyNode, type WfFlowNode } from "./CanvasNode";
import { nodeBox } from "@/lib/workflows/client/node-box";

const NODE_TYPES = { wfNode: CanvasNode, wfSticky: StickyNode };
const EDGE_TYPES = { wfEdge: CanvasEdge };

export function edgeId(input: Required<ConnectInput>): string {
  return [input.source, input.type, input.sourceOutput, input.target, input.targetInput].map((part) => encodeURIComponent(String(part))).join("|");
}

export function parseEdgeId(id: string): Required<ConnectInput> {
  const [source, type, sourceOutput, target, targetInput] = id.split("|").map(decodeURIComponent);
  return { source, type: type as ConnectionType, sourceOutput: Number(sourceOutput), target, targetInput: Number(targetInput) };
}

function parseHandle(handle: string | null | undefined): { type: ConnectionType; index: number } {
  const match = /^(?:in|out)-([A-Za-z_]+)-(\d+)$/.exec(handle ?? "");
  return match ? { type: match[1] as ConnectionType, index: Number(match[2]) } : { type: "main", index: 0 };
}

export interface WorkflowCanvasProps {
  workflow: WorkflowFile;
  types: Map<string, NodeTypeDescription>;
  run: RunView;
  issues: Issue[];
  serverPorts?: ServerPorts;
  selection: string[];
  readOnly?: boolean;
  actions: CanvasNodeActions;
  onSelect?: (names: string[]) => void;
  onMove?: (positions: Record<string, [number, number]>) => void;
  onConnect?: (input: Required<ConnectInput>) => void;
  onInsertOnEdge?: (input: Required<ConnectInput>) => void;
  onDisconnect?: (input: Required<ConnectInput>) => void;
  onPaneMenu?: (at: { x: number; y: number }) => void;
  onInit?: (instance: ReactFlowInstance<WfFlowNode, WfFlowEdge>) => void;
  /** Agent profiles by name: colour and model on the agent card. */
  agentCatalog?: Map<string, { displayName: string; color?: string; model?: string }>;
  /** The builder's proposal (10 §4): each node's part by name, and the new edges (`source>target`). */
  preview?: { nodes: Map<string, "added" | "changed" | "removed">; edges: Set<string>; removedEdges?: Set<string> };
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  const { workflow, types, run, issues, serverPorts, selection, readOnly = false, actions, agentCatalog, preview } = props;
  const mobile = useIsMobile();
  const editable = !readOnly && !mobile;

  const derivedNodes = useMemo<WfFlowNode[]>(() => {
    const selected = new Set(selection);
    const connected = new Map<string, Set<number>>();
    // Sub-nodes per root and port: the model on the agent card, and full ports lose their "+".
    const subs = new Map<string, Map<string, string[]>>();
    for (const [source, byType] of Object.entries(workflow.connections ?? {})) {
      (byType?.main ?? []).forEach((targets, index) => {
        if ((targets ?? []).length) entryOf(connected, source, () => new Set()).add(index);
      });
      for (const [type, outputs] of Object.entries(byType ?? {})) {
        if (type === "main") continue;
        for (const target of (outputs ?? []).flat()) {
          if (!target) continue;
          const byPort = entryOf(subs, target.node, () => new Map<string, string[]>());
          byPort.set(type, [...(byPort.get(type) ?? []), source]);
        }
      }
    }
    const byName = new Map(workflow.nodes.map((node) => [node.name, node]));
    const fixedText = (value: unknown) => (typeof value === "string" && value && !value.startsWith("=") ? value : undefined);
    return workflow.nodes.map((node) => {
      const description = types.get(node.type);
      const sticky = node.type === "core.stickyNote";
      const box = nodeBox(node, description);
      const ports = resolveNodePorts(node, description, serverPorts);
      const nodeSubs = subs.get(node.name);
      const fullSubPorts = new Set(ports.inputs
        .filter((port) => port.type !== "main" && port.maxConnections !== undefined && (nodeSubs?.get(port.type)?.length ?? 0) >= port.maxConnections)
        .map((port) => port.type));
      let agent: { profile?: string; color?: string; model?: string } | undefined;
      if (description?.group.includes("agent")) {
        const profileName = fixedText(node.parameters.agentProfile);
        const profile = profileName ? agentCatalog?.get(profileName) : undefined;
        const modelNode = nodeSubs?.get("ai_model")?.map((name) => byName.get(name)).find(Boolean);
        const model = fixedText(modelNode?.parameters.model) ?? fixedText(node.parameters.model) ?? profile?.model;
        agent = {
          ...(profileName ? { profile: profile?.displayName ?? profileName } : {}),
          ...(profile?.color ? { color: profile.color } : {}),
          ...(model ? { model } : {}),
        };
      }
      return {
        id: node.id,
        type: sticky ? "wfSticky" : "wfNode",
        position: { x: node.position[0], y: node.position[1] },
        selected: selected.has(node.name),
        draggable: editable,
        connectable: editable,
        zIndex: sticky ? -1 : 0,
        width: box.width,
        height: box.height,
        data: {
          node,
          ...(description ? { description } : {}),
          ports,
          ...(fullSubPorts.size ? { fullSubPorts } : {}),
          ...(agent ? { agent } : {}),
          ...(preview?.nodes.get(node.name) ? { preview: preview.nodes.get(node.name) } : {}),
          ...(run.nodes[node.name] ? { run: run.nodes[node.name] } : {}),
          issues: issues.filter((issue) => issue.nodeName === node.name),
          pinned: Boolean(workflow.pinData?.[node.name]),
          readOnly: !editable,
          connectedOutputs: connected.get(node.name) ?? new Set(),
          actions,
        },
      };
    });
  }, [workflow, types, run, issues, serverPorts, selection, editable, actions, agentCatalog, preview]);

  const [nodes, setNodes] = useState<WfFlowNode[]>(derivedNodes);
  useEffect(() => setNodes(derivedNodes), [derivedNodes]);

  const idToName = useMemo(() => new Map(workflow.nodes.map((node) => [node.id, node.name])), [workflow.nodes]);
  const nameToId = useMemo(() => new Map(workflow.nodes.map((node) => [node.name, node.id])), [workflow.nodes]);

  const { onDisconnect, onInsertOnEdge } = props;
  const edges = useMemo<WfFlowEdge[]>(() => {
    const result: WfFlowEdge[] = [];
    for (const [source, byType] of Object.entries(workflow.connections ?? {})) {
      const sourceId = nameToId.get(source);
      if (!sourceId) continue;
      for (const [type, outputs] of Object.entries(byType ?? {})) {
        (outputs ?? []).forEach((targets, outputIndex) => {
          for (const target of targets ?? []) {
            const targetId = nameToId.get(target.node);
            if (!targetId) continue;
            const input = { source, type: type as ConnectionType, sourceOutput: outputIndex, target: target.node, targetInput: target.index };
            const id = edgeId(input);
            const count = type === "main" ? edgeItemCount(run, source, outputIndex) : undefined;
            result.push({
              id,
              type: "wfEdge",
              source: sourceId,
              target: targetId,
              sourceHandle: type === "main" ? `out-main-${outputIndex}` : `out-${type}-0`,
              targetHandle: type === "main" ? `in-main-${target.index}` : `in-${type}-0`,
              data: {
                ...(count !== undefined ? { itemCount: count } : {}),
                success: count !== undefined && run.nodes[target.node]?.status !== "error",
                sub: type !== "main",
                ...(preview?.edges.has(`${source}>${target.node}`) ? { proposed: true } : {}),
                ...(preview?.removedEdges?.has(`${source}>${target.node}`) ? { removed: true } : {}),
                readOnly: !editable,
                onInsert: (edge) => onInsertOnEdge?.(parseEdgeId(edge)),
                onDelete: (edge) => onDisconnect?.(parseEdgeId(edge)),
              },
            });
          }
        });
      }
    }
    return result;
  }, [workflow.connections, nameToId, run, editable, onDisconnect, onInsertOnEdge, preview]);

  const { onMove, onSelect, onConnect } = props;
  const onNodesChange = useCallback((changes: NodeChange<WfFlowNode>[]) => {
    // Positions stay local while dragging; selection goes to the editor store, which feeds it back.
    const moves = changes.filter((change) => change.type === "position" || change.type === "dimensions");
    if (moves.length) setNodes((current) => applyNodeChanges(moves, current));
    const picks = changes.filter((change) => change.type === "select");
    if (picks.length && onSelect) {
      const next = new Set(selection);
      for (const change of picks) {
        const name = idToName.get(change.id);
        if (!name) continue;
        if (change.selected) next.add(name);
        else next.delete(name);
      }
      onSelect(workflow.nodes.map((node) => node.name).filter((name) => next.has(name)));
    }
  }, [onSelect, selection, idToName, workflow.nodes]);

  const onNodeDragStop = useCallback((_event: unknown, _node: WfFlowNode, dragged: WfFlowNode[]) => {
    const positions: Record<string, [number, number]> = {};
    for (const node of dragged) {
      const name = idToName.get(node.id);
      if (name) positions[name] = [node.position.x, node.position.y];
    }
    onMove?.(positions);
  }, [idToName, onMove]);

  const handleConnect = useCallback((connection: FlowConnection) => {
    const source = idToName.get(connection.source);
    const target = idToName.get(connection.target);
    if (!source || !target) return;
    const out = parseHandle(connection.sourceHandle);
    const into = parseHandle(connection.targetHandle);
    if (out.type !== into.type) return;
    onConnect?.({ source, target, type: out.type, sourceOutput: out.index, targetInput: into.index });
  }, [idToName, onConnect]);

  const isValidConnection = useCallback((connection: FlowConnection | WfFlowEdge) => {
    if (connection.source === connection.target) return false;
    return parseHandle(connection.sourceHandle).type === parseHandle(connection.targetHandle).type;
  }, []);

  return (
    <ReactFlow<WfFlowNode, WfFlowEdge>
      className="wf-flow"
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      edgeTypes={EDGE_TYPES}
      onNodesChange={onNodesChange}
      onNodeDragStop={onNodeDragStop}
      onConnect={handleConnect}
      isValidConnection={isValidConnection}
      onPaneContextMenu={(event) => {
        event.preventDefault();
        props.onPaneMenu?.({ x: event.clientX, y: event.clientY });
      }}
      onInit={props.onInit}
      snapToGrid
      snapGrid={[20, 20]}
      minZoom={0.2}
      maxZoom={2.5}
      fitView
      fitViewOptions={{ maxZoom: 1, padding: 0.25 }}
      deleteKeyCode={null}
      selectionKeyCode={null}
      multiSelectionKeyCode="Shift"
      selectionOnDrag={editable}
      panOnDrag={editable ? [1] : true}
      panActivationKeyCode="Space"
      panOnScroll={editable}
      zoomOnPinch
      zoomOnDoubleClick={false}
      nodesDraggable={editable}
      nodesConnectable={editable}
      elementsSelectable
      attributionPosition="top-right"
    >
      <Background variant={BackgroundVariant.Dots} gap={20} size={1.4} className="wf-flow-bg" />
      {!mobile && <MiniMap pannable zoomable className="wf-minimap" nodeBorderRadius={8} ariaLabel="Minimap" />}
    </ReactFlow>
  );
}
