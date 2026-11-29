"use client";

// [agentic-fork] Items of a node run as Schema, Table or JSON (09-ui.md §5), used for the NDV's
// INPUT and OUTPUT columns. Tables render 200 rows at a time.

import { useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { cellText, kindOf, schemaOf, tableColumns, type SchemaField } from "@/lib/workflows/client/data-view";
import type { Item } from "@/lib/workflows/types";

export type DataMode = "schema" | "table" | "json";

const PAGE = 200;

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

export function ItemsView({ items, mode }: { items: readonly Item[]; mode: DataMode }) {
  const { t } = useI18n();
  if (!items.length) return <p className="wf-muted wf-data-empty">{t("workflows.data.noItems")}</p>;
  if (mode === "json") return <JsonView items={items} />;
  if (mode === "table") return <TableView items={items} />;
  return <SchemaView items={items} />;
}

function JsonView({ items }: { items: readonly Item[] }) {
  const text = useMemo(() => JSON.stringify(items.map((item) => item.json), null, 2), [items]);
  return <pre className="wf-json" tabIndex={0}>{text}</pre>;
}

function TableView({ items }: { items: readonly Item[] }) {
  const { t } = useI18n();
  const [shown, setShown] = useState(PAGE);
  const columns = useMemo(() => tableColumns(items), [items]);
  if (!columns.length) return <p className="wf-muted wf-data-empty">{t("workflows.data.emptyItems", { count: items.length })}</p>;
  return (
    <div className="wf-table-wrap" tabIndex={0}>
      <table className="wf-table">
        <thead>
          <tr>
            <th scope="col" className="wf-table-index">#</th>
            {columns.map((column) => <th key={column} scope="col">{column}</th>)}
          </tr>
        </thead>
        <tbody>
          {items.slice(0, shown).map((item, index) => (
            <tr key={index}>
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
          ))}
        </tbody>
      </table>
      {items.length > shown && (
        <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => setShown((count) => count + PAGE)}>
          {t("workflows.data.showMore", { count: items.length - shown })}
        </button>
      )}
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
  return (
    <li role="treeitem" aria-expanded={field.children ? true : undefined} aria-selected={false}>
      <div className="wf-schema-row" title={`{{ $json.${field.path} }}`}>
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
