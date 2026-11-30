"use client";

// [agentic-fork] The expression field (09-ui.md §6, 03-expressions.md §5): autocomplete of roots,
// fields of the available data, methods by type and node names; a live preview evaluated on the
// server against the editor's run data (150 ms debounce); fields dragged from INPUT insert at the
// caret.

import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { WfIcon } from "../icons";
import { expressionTokens } from "@/lib/workflows/client/expression-highlight";
import { completeExpression, DRAG_MIME, insertIntoValue, mappingExpression, type CompletionResult, type DraggedField } from "@/lib/workflows/client/expression-complete";
import type { SchemaField } from "@/lib/workflows/client/data-view";

export interface ExpressionEnvironment {
  fields: readonly SchemaField[];
  nodes: readonly string[];
  nodeFields(name: string): readonly SchemaField[];
  hasData: boolean;
  preview?(expression: string): Promise<{ ok: true; value: unknown; type: string } | { ok: false; error: string }>;
}

export const ExpressionEnvironmentContext = createContext<ExpressionEnvironment | null>(null);

export function useExpressionEnvironment(): ExpressionEnvironment | null {
  return useContext(ExpressionEnvironmentContext);
}

/** The text a field drop inserts, or null when the drag is not a field. */
export function droppedSnippet(event: React.DragEvent): string | null {
  const raw = event.dataTransfer.getData(DRAG_MIME);
  if (!raw) return null;
  try {
    const field = JSON.parse(raw) as DraggedField;
    return typeof field.path === "string" ? mappingExpression(field.path, field.node, field.direct) : null;
  } catch {
    return null;
  }
}

export function isFieldDrag(event: React.DragEvent): boolean {
  return [...event.dataTransfer.types].includes(DRAG_MIME);
}

function previewText(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

interface Props {
  id: string;
  /** Without the leading "=". */
  value: string;
  readOnly?: boolean;
  autoFocusEnd?: boolean;
  onChange: (text: string) => void;
}

export function ExpressionInput({ id, value, readOnly, autoFocusEnd, onChange, minRows = 1, maxRows = 6, label }: Props & { minRows?: number; maxRows?: number; label?: string }) {
  const { t } = useI18n();
  const env = useExpressionEnvironment();
  const listId = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [completion, setCompletion] = useState<CompletionResult | null>(null);
  const [active, setActive] = useState(0);
  const [dropping, setDropping] = useState(false);
  const [preview, setPreview] = useState<{ ok: true; value: unknown; type: string } | { ok: false; error: string } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [large, setLarge] = useState(false);
  const layer = useRef<HTMLSpanElement>(null);
  const tokens = useMemo(() => expressionTokens(value), [value]);
  const pendingCaret = useRef<number | null>(null);

  useEffect(() => {
    if (!autoFocusEnd || !ref.current) return;
    const end = ref.current.value.length;
    ref.current.focus();
    ref.current.setSelectionRange(end, end);
  }, [autoFocusEnd]);

  useEffect(() => {
    if (pendingCaret.current === null || !ref.current) return;
    ref.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [value]);

  // Live preview, debounced; nothing to evaluate without data.
  useEffect(() => {
    if (!env?.preview || !env.hasData || !value.includes("{{")) {
      setPreview(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      env.preview!(`=${value}`).then((result) => live && setPreview(result)).catch(() => undefined);
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [env, value]);

  const refresh = (text: string, caret: number) => {
    if (!env || readOnly) {
      setCompletion(null);
      return;
    }
    const next = completeExpression(text, caret, env);
    setCompletion(next && next.options.length ? { ...next, options: next.options.slice(0, 40) } : null);
    setActive(0);
  };

  const apply = (index: number) => {
    if (!completion) return;
    const option = completion.options[index];
    if (!option) return;
    const text = value.slice(0, completion.from) + option.apply + value.slice(completion.to);
    pendingCaret.current = completion.from + (option.caret ?? option.apply.length);
    onChange(text);
    setCompletion(null);
    window.requestAnimationFrame(() => {
      if (ref.current) refresh(ref.current.value, ref.current.selectionStart ?? 0);
    });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!completion) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => (index + 1) % completion.options.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => (index - 1 + completion.options.length) % completion.options.length);
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      apply(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setCompletion(null);
    }
  };

  const insertAtCaret = (snippet: string) => {
    const element = ref.current;
    const at = element ? element.selectionStart ?? value.length : value.length;
    const end = element ? element.selectionEnd ?? at : at;
    pendingCaret.current = at + snippet.length;
    onChange(value.slice(0, at) + snippet + value.slice(end));
  };

  const shownPreview = useMemo(() => {
    if (!value.includes("{{")) return null;
    if (!env?.hasData) return <p className="wf-expr-preview is-empty">{t("workflows.expr.noData")}</p>;
    if (!preview) return null;
    if (!preview.ok) return <p className="wf-expr-preview is-error" role="status">{preview.error}</p>;
    const text = previewText(preview.value);
    const long = text.length > 160;
    return (
      <p className="wf-expr-preview" role="status">
        <span className="wf-expr-type">{preview.type}</span>
        <span className="wf-expr-value">{long && !expanded ? `${text.slice(0, 160)}…` : text}</span>
        {long && <button type="button" className="wf-link" onClick={() => setExpanded((value) => !value)}>{expanded ? t("workflows.expr.less") : t("workflows.expr.more")}</button>}
      </p>
    );
  }, [env?.hasData, preview, value, expanded, t]);

  return (
    <div className={`wf-expr${dropping ? " is-drop" : ""}`}>
      <div className="wf-expr-box">
      {/* Syntax colours (09 §6): a layer under a transparent textarea, which keeps native editing. */}
      <div className="wf-input wf-mono wf-expression wf-expr-layer" aria-hidden="true">
        <span ref={layer}>
          {tokens.map((token, index) => (token.kind === "text" || token.kind === "plain" ? token.text : <span key={index} className={`wf-ex-${token.kind}`}>{token.text}</span>))}
          {"\n"}
        </span>
      </div>
      <textarea
        ref={ref}
        id={id}
        className="wf-input wf-mono wf-expression wf-expr-input"
        rows={Math.min(maxRows, Math.max(minRows, value.split("\n").length))}
        aria-label={label}
        onScroll={(event) => {
          if (layer.current) layer.current.style.transform = `translate(${-event.currentTarget.scrollLeft}px, ${-event.currentTarget.scrollTop}px)`;
        }}
        value={value}
        readOnly={readOnly}
        spellCheck={false}
        placeholder="{{ $json.field }}"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={Boolean(completion)}
        aria-controls={completion ? listId : undefined}
        aria-activedescendant={completion ? `${listId}-${active}` : undefined}
        onChange={(event) => {
          onChange(event.target.value);
          refresh(event.target.value, event.target.selectionStart ?? event.target.value.length);
        }}
        onKeyDown={onKeyDown}
        onClick={(event) => refresh(event.currentTarget.value, event.currentTarget.selectionStart ?? 0)}
        onBlur={() => window.setTimeout(() => setCompletion(null), 120)}
        onDragOver={(event) => {
          if (readOnly || !isFieldDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDropping(true);
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(event) => {
          setDropping(false);
          const snippet = droppedSnippet(event);
          if (!snippet || readOnly) return;
          event.preventDefault();
          ref.current?.focus();
          insertAtCaret(snippet);
        }}
      />
      {!readOnly && maxRows <= 6 && (
        <button type="button" className="wf-expr-expand" aria-label={t("workflows.expr.openLarge")} title={t("workflows.expr.openLarge")} onClick={() => setLarge(true)}>
          <WfIcon name="fit" size={12} />
        </button>
      )}
      </div>
      {completion && (
        <ul id={listId} className="wf-complete" role="listbox" aria-label={t("workflows.expr.suggestions")}>
          {completion.options.map((option, index) => (
            <li
              key={`${option.label}:${index}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={index === active ? "is-on" : ""}
              onMouseDown={(event) => {
                event.preventDefault();
                apply(index);
              }}
            >
              <span className="wf-complete-label">{option.label}</span>
              {option.detail && <span className="wf-complete-detail">{option.detail}</span>}
            </li>
          ))}
        </ul>
      )}
      {shownPreview}
      {large && (
        <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setLarge(false)}>
          <div className="wf-dialog wf-expr-dialog" role="dialog" aria-modal="true" aria-label={t("workflows.expr.editor")} onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setLarge(false);
            }
          }}>
            <h2>{t("workflows.expr.editor")}</h2>
            <ExpressionInput id={`${id}-large`} value={value} onChange={onChange} minRows={12} maxRows={24} autoFocusEnd label={t("workflows.expr.editor")} />
            <div className="wf-row wf-dialog-actions">
              <span className="wf-spacer" />
              <button type="button" className="wf-btn wf-btn-primary" onClick={() => setLarge(false)}>{t("workflows.close")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Drop target for the single-line value inputs of Edit Fields and conditions: a field dragged from
 * INPUT is inserted at the caret, and a fixed value becomes an expression (03 §5).
 */
export function fieldDropProps(stored: unknown, readOnly: boolean | undefined, apply: (next: string) => void) {
  if (readOnly) return {};
  return {
    onDragOver: (event: React.DragEvent<HTMLInputElement>) => {
      if (!isFieldDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    onDrop: (event: React.DragEvent<HTMLInputElement>) => {
      const snippet = droppedSnippet(event);
      if (!snippet) return;
      event.preventDefault();
      const empty = stored === undefined || stored === null || stored === "";
      apply(insertIntoValue(empty ? "" : stored, snippet, empty ? undefined : event.currentTarget.selectionStart ?? undefined));
    },
  };
}
