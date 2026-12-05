// [agentic-fork] The editor's view of its canvas: the React Flow instance once it is ready, the
// canvas element, and the last pointer position in flow coordinates (where Paste and a sticky go).
import { useCallback, useMemo, useRef } from "react";

interface Animated {
  duration?: number;
}

/** What the editor asks of the canvas's React Flow instance. */
export interface CanvasView {
  screenToFlowPosition(point: { x: number; y: number }): { x: number; y: number };
  fitView(options: Animated & { maxZoom?: number; padding?: number }): unknown;
  setCenter(x: number, y: number, options: Animated & { zoom?: number }): unknown;
  getZoom(): number;
  zoomTo(zoom: number, options: Animated): unknown;
  zoomIn(options: Animated): unknown;
  zoomOut(options: Animated): unknown;
}

export type ZoomAction = "zoomFit" | "zoomReset" | "zoomIn" | "zoomOut";

export function useCanvasViewport() {
  const flow = useRef<CanvasView | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<[number, number] | null>(null);

  const attach = useCallback((instance: CanvasView) => {
    flow.current = instance;
  }, []);

  const toFlow = useCallback((at: { x: number; y: number }): [number, number] => {
    const point = flow.current?.screenToFlowPosition(at) ?? { x: 0, y: 0 };
    return [point.x, point.y];
  }, []);

  const trackPointer = useCallback((event: { clientX: number; clientY: number }) => {
    if (flow.current) pointer.current = toFlow({ x: event.clientX, y: event.clientY });
  }, [toFlow]);

  /** The top-left corner of a 100 px node in the middle of the view. */
  const center = useCallback((): [number, number] => {
    const rect = hostRef.current?.getBoundingClientRect();
    if (!flow.current || !rect) return [0, 0];
    const [x, y] = toFlow({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    return [x - 50, y - 50];
  }, [toFlow]);

  const zoom = useCallback((action: ZoomAction) => {
    const view = flow.current;
    if (action === "zoomFit") view?.fitView({ maxZoom: 1, padding: 0.25, duration: 200 });
    else if (action === "zoomReset") view?.zoomTo(1, { duration: 200 });
    else if (action === "zoomIn") view?.zoomIn({ duration: 150 });
    else view?.zoomOut({ duration: 150 });
  }, []);

  /** Centres a box at the current zoom. */
  const reveal = useCallback((position: [number, number], box: { width: number; height: number }) => {
    const view = flow.current;
    view?.setCenter(position[0] + box.width / 2, position[1] + box.height / 2, { zoom: view.getZoom(), duration: 150 });
  }, []);

  /** The last pointer position on the canvas, if any. */
  const pointerAt = useCallback(() => pointer.current ?? undefined, []);

  return useMemo(() => ({ hostRef, attach, toFlow, trackPointer, center, zoom, reveal, pointerAt }), [attach, toFlow, trackPointer, center, zoom, reveal, pointerAt]);
}

export type CanvasViewport = ReturnType<typeof useCanvasViewport>;
