// [agentic-fork] Connections (09-ui.md §3.2): bezier, a loop back to an earlier node as an arc
// below both, "N items" after a run, and on hover "+" (insert a node) and delete.

import { itemsLabel } from "@/lib/workflows/client/format";
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from "@xyflow/react";
import { memo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { WfIcon } from "../icons";

export interface CanvasEdgeData extends Record<string, unknown> {
  itemCount?: number;
  success?: boolean;
  sub?: boolean;
  /** New in the builder's proposal (10 §4). */
  proposed?: boolean;
  /** A connection the builder's proposal removes (shown during the preview). */
  removed?: boolean;
  readOnly: boolean;
  onInsert(edgeId: string): void;
  onDelete(edgeId: string): void;
}

export type WfFlowEdge = Edge<CanvasEdgeData, "wfEdge">;

/** An arc that leaves right, drops below both nodes and comes back in from the left. */
export function loopPath(sx: number, sy: number, tx: number, ty: number): [string, number, number] {
  const depth = Math.max(sy, ty) + 80;
  const reach = 40;
  const path = `M ${sx} ${sy} C ${sx + reach * 2} ${sy}, ${sx + reach * 2} ${depth}, ${sx} ${depth} L ${tx} ${depth} C ${tx - reach * 2} ${depth}, ${tx - reach * 2} ${ty}, ${tx} ${ty}`;
  return [path, (sx + tx) / 2, depth];
}

function CanvasEdgeView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected, markerEnd }: EdgeProps<WfFlowEdge>) {
  const { t } = useI18n();
  const [hover, setHover] = useState(false);
  const backwards = !data?.sub && targetX < sourceX - 20;
  const [path, labelX, labelY] = backwards
    ? loopPath(sourceX, sourceY, targetX, targetY)
    : getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const className = ["wf-edge", data?.success ? "is-success" : "", data?.sub ? "is-sub" : "", data?.proposed ? "is-proposed" : "", data?.removed ? "is-removed" : "", selected ? "is-selected" : "", hover ? "is-hover" : ""].filter(Boolean).join(" ");
  return (
    <>
      <path d={path} className="wf-edge-hit" fill="none" strokeWidth={20} stroke="transparent" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} />
      <BaseEdge id={id} path={path} className={className} {...(markerEnd ? { markerEnd } : {})} />
      <EdgeLabelRenderer>
        <div
          className="wf-edge-label nodrag nopan"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
        >
          {data?.itemCount !== undefined && !hover && (
            <span className={`wf-edge-count${data.success ? " is-success" : ""}`}>{itemsLabel(t, data.itemCount)}</span>
          )}
          {hover && !data?.readOnly && (
            <span className="wf-edge-actions">
              {!data?.sub && (
                <button type="button" className="wf-icon-btn" aria-label={t("workflows.edge.insert")} title={t("workflows.edge.insert")} onClick={() => data?.onInsert(id)}>
                  <WfIcon name="plus" size={13} />
                </button>
              )}
              <button type="button" className="wf-icon-btn" aria-label={t("workflows.edge.delete")} title={t("workflows.edge.delete")} onClick={() => data?.onDelete(id)}>
                <WfIcon name="trash" size={13} />
              </button>
            </span>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

export const CanvasEdge = memo(CanvasEdgeView);
