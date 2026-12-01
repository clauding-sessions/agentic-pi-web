"use client";

// [agentic-fork] Items of a node run as Schema, Table or JSON (09-ui.md §5), used for the NDV's
// INPUT and OUTPUT columns. The table renders only the rows in view (virtual scrolling), its columns
// can be resized, and hovering a row marks the linked items on the other side (pairedItem); JSON
// has syntax colours.

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { cellText, childPath, isLinkedRow, jsonTokens, kindOf, pairedIndexes, schemaOf, tableColumns, visibleRange, type HoveredItem, type SchemaField } from "@/lib/workflows/client/data-view";
import { DRAG_MIME, mappingExpression, type DraggedField } from "@/lib/workflows/client/expression-complete";
import type { Item } from "@/lib/workflows/types";

export type DataMode = "schema" | "table" | "json";

/** First guess of a row's height; the table measures its real rows (themes and touch differ). */
const ROW_HEIGHT = 35;
/** Larger JSON is shown without colours (tokenizing it would stall the page). */
const MAX_COLOURED_JSON = 300_000;
const MIN_COLUMN_WIDTH = 60;

/** The item under the pointer in either column (NDV), for marking the linked ones. */
export const ItemHoverContext = createContext<{ hovered: HoveredItem | null; setHovered: (next: HoveredItem | null) => void } | null>(null);

/** Where dragged fields come from (INPUT only): the node and whether it is the direct parent. */
const DragSourceContext = createContext<{ node?: string; direct: boolean } | null>(null);

function dragProps(source: { node?: string; direct: boolean } | null, path: string) {
  if (!source) return {};
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      const field: DraggedField = { path, direct: source.direct, ...(source.node ? { node: source.node } : {}) };
      event.dataTransfer.setData(DRAG_MIME, JSON.stringify(field));
      event.dataTransfer.setData("text/plain", mappingExpression(path, source.node, source.direct));
      event.dataTransfer.effectAllowed = "copy";
    },
  };
}

export function DataModeSwitch({ mode, onMode, label }: { mode: DataMode; onMode: (mode: DataMode) => void; label: string }) {
  const { t } = useI18n();
  return (
    <div className="wf-seg" role="tablist" aria-label={label}>
      {(["schema", "table", "json"] as const).map((entry) => (
        <button key={entry} type="button" role="tab" aria-selected={mode === entry} className={mode === entry ? "is-on" : ""} onClick={() => onMode(entry)}>
          {t(`workflows.data.${entry}`)}
        </button>
      ))}
    </div>
  );
}

export function ItemsView({ items, mode, dragSource, side }: { items: readonly Item[]; mode: DataMode; dragSource?: { node?: string; direct: boolean }; side?: "input" | "output" }) {
  const { t } = useI18n();
  if (!items.length) return <p className="wf-muted wf-data-empty">{t("workflows.data.noItems")}</p>;
  const view = mode === "json" ? <JsonView items={items} /> : mode === "table" ? <TableView items={items} {...(side ? { side } : {})} /> : <SchemaView items={items} />;
  return <DragSourceContext.Provider value={dragSource ?? null}>{view}</DragSourceContext.Provider>;
}

function JsonView({ items }: { items: readonly Item[] }) {
  const text = useMemo(() => JSON.stringify(items.map((item) => item.json), null, 2), [items]);
  const tokens = useMemo(() => (text.length <= MAX_COLOURED_JSON ? jsonTokens(text) : null), [text]);
  return (
    <pre className="wf-json" tabIndex={0}>
      {tokens ? tokens.map((token, index) => (token.kind === "punct" ? token.text : <span key={index} className={`wf-json-${token.kind}`}>{token.text}</span>)) : text}
    </pre>
  );
}

function TableView({ items, side }: { items: readonly Item[]; side?: "input" | "output" }) {
  const { t } = useI18n();
  const drag = useContext(DragSourceContext);
  const hover = useContext(ItemHoverContext);
  const columns = useMemo(() => tableColumns(items), [items]);
  const wrap = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<[number, number]>(() => [0, Math.min(items.length, 60)]);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [rowHeight, setRowHeight] = useState(ROW_HEIGHT);

  // Virtual rows: the NDV column scrolls; only the rows in view (plus a margin) render.
  useEffect(() => {
    const table = wrap.current;
    const scroller = table?.closest(".wf-ndv-scroll") as HTMLElement | null;
    const update = () => {
      if (!table) return;
      const measured = table.querySelector<HTMLTableRowElement>("tbody tr:not(.wf-table-spacer)")?.offsetHeight;
      const height = measured && measured > 0 ? measured : ROW_HEIGHT;
      setRowHeight((current) => (current === height ? current : height));
      const top = scroller ? scroller.scrollTop - (table.offsetTop - scroller.offsetTop) - height : 0;
      const viewport = scroller?.clientHeight ?? window.innerHeight;
      const next = visibleRange(Math.max(0, top), viewport, height, items.length);
      setRange((current) => (current[0] === next[0] && current[1] === next[1] ? current : next));
    };
    update();
    scroller?.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      scroller?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [items.length]);

  const startResize = (column: string, event: React.PointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const header = event.currentTarget.parentElement;
    const startX = event.clientX;
    const startWidth = header?.getBoundingClientRect().width ?? 120;
    const move = (moved: PointerEvent) => setWidths((current) => ({ ...current, [column]: Math.max(MIN_COLUMN_WIDTH, Math.round(startWidth + moved.clientX - startX)) }));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (!columns.length) return <p className="wf-muted wf-data-empty">{t("workflows.data.emptyItems", { count: items.length })}</p>;
  const [first, last] = range;
  return (
    <div className="wf-table-wrap" tabIndex={0} ref={wrap} onMouseLeave={() => hover?.setHovered(null)}>
      <table className={`wf-table${Object.keys(widths).length ? " is-sized" : ""}`}>
        <colgroup>
          <col className="wf-table-index" style={{ width: 48 }} />
          {columns.map((column) => <col key={column} style={widths[column] ? { width: widths[column] } : undefined} />)}
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className="wf-table-index">#</th>
            {columns.map((column) => (
              <th key={column} scope="col" className={drag ? "wf-draggable" : undefined} {...dragProps(drag, childPath("", column))}>
                {column}
                <span className="wf-col-resize" role="separator" aria-orientation="vertical" aria-label={t("workflows.data.resizeColumn", { column })} onPointerDown={(event) => startResize(column, event)} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {first > 0 && <tr className="wf-table-spacer" style={{ height: first * rowHeight }} aria-hidden="true"><td colSpan={columns.length + 1} /></tr>}
          {items.slice(first, last).map((item, offset) => {
            const index = first + offset;
            const linked = side && hover ? isLinkedRow(side, index, item, hover.hovered) : false;
            return (
              <tr key={index} className={linked ? "is-linked" : undefined}
                onMouseEnter={side && hover ? () => hover.setHovered({ side, index, paired: side === "output" ? pairedIndexes(item) : [] }) : undefined}>
                <td className="wf-table-index">{index + 1}</td>
                {columns.map((column) => {
                  const value = item.json?.[column];
                  const kind = kindOf(value);
                  return (
                    <td key={column} className={kind === "object" || kind === "array" ? "wf-cell-json" : kind === "undefined" ? "wf-cell-missing" : ""} title={cellText(value)}>
                      {cellText(value)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {last < items.length && <tr className="wf-table-spacer" style={{ height: (items.length - last) * rowHeight }} aria-hidden="true"><td colSpan={columns.length + 1} /></tr>}
        </tbody>
      </table>
    </div>
  );
}

function SchemaView({ items }: { items: readonly Item[] }) {
  const fields = useMemo(() => schemaOf(items), [items]);
  const { t } = useI18n();
  if (!fields.length) return <p className="wf-muted wf-data-empty">{t("workflows.data.emptyItems", { count: items.length })}</p>;
  return <ul className="wf-schema" role="tree">{fields.map((field) => <SchemaRow key={field.path} field={field} />)}</ul>;
}

const KIND_MARK: Record<string, string> = { string: "T", number: "#", boolean: "◐", null: "∅", array: "[ ]", object: "{ }", undefined: "?" };

function SchemaRow({ field }: { field: SchemaField }) {
  const { t } = useI18n();
  const drag = useContext(DragSourceContext);
  return (
    <li role="treeitem" aria-expanded={field.children ? true : undefined} aria-selected={false}>
      <div className={`wf-schema-row${drag ? " wf-draggable" : ""}`} title={mappingExpression(field.path, drag?.node, drag?.direct ?? true)} {...dragProps(drag, field.path)}>
        <span className="wf-kind" aria-label={t(`workflows.filter.type.${field.kind === "null" || field.kind === "undefined" ? "object" : field.kind}`)}>{KIND_MARK[field.kind]}</span>
        <span className="wf-schema-key">{field.key}</span>
        {field.sample !== undefined && <span className="wf-schema-sample">{field.sample}</span>}
      </div>
      {field.children && field.children.length > 0 && (
        <ul role="group">{field.children.map((child) => <SchemaRow key={child.path} field={child} />)}</ul>
      )}
    </li>
  );
}
