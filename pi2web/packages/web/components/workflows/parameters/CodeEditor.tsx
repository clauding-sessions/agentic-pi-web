"use client";

// [agentic-fork] The editor of `code` and `json` parameters (Code node, JSON fields): a textarea over
// a Prism rendering of the same text, with line numbers and Tab indentation. Pi Web already ships
// Prism (react-syntax-highlighter's PrismLight, languages loaded on demand), so no editor library is
// added; the textarea keeps native undo, IME, selection and mobile keyboards. Tokens are coloured by
// class from the theme tokens in workflows.css (no inline Prism theme: it would not follow the theme).

import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { usePrismLanguages } from "@/hooks/usePrismLanguages";
import { completeCode, type CodeCompletionResult } from "@/lib/workflows/client/code-complete";

const INDENT = "  ";
/** Matches .wf-code-editor in workflows.css: line height and the text's padding. */
const LINE_HEIGHT = 19;
const PAD_TOP = 8;
const PAD_LEFT = 10;

/** What the NDV knows for a Code node's editor (04 §1): node names for suggestions, the line a failed run names. */
export const CodeEditorContext = createContext<{ nodeNames: readonly string[]; errorLine?: number }>({ nodeNames: [] });

let measureCanvas: HTMLCanvasElement | undefined;
function charWidth(element: HTMLElement): number {
  measureCanvas ??= document.createElement("canvas");
  const context = measureCanvas.getContext("2d");
  if (!context) return 7.5;
  const style = getComputedStyle(element);
  context.font = `${style.fontSize} ${style.fontFamily}`;
  return context.measureText("M").width || 7.5;
}

export function CodeEditor({ id, value, onChange, language, rows = 12, readOnly = false, label }: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  language: "javascript" | "python" | "json" | "markdown" | "text";
  rows?: number;
  readOnly?: boolean;
  label?: string;
}) {
  const prismReady = usePrismLanguages(language !== "text");
  const layer = useRef<HTMLDivElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const lineCount = useMemo(() => value.split("\n").length, [value]);
  const { nodeNames, errorLine } = useContext(CodeEditorContext);
  const suggests = !readOnly && (language === "javascript" || language === "python");
  const [completion, setCompletion] = useState<(CodeCompletionResult & { top: number; left: number }) | null>(null);
  const [active, setActive] = useState(0);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  // The selection an edit of ours (indent, a completion) leaves; set as soon as the new value is in the
  // textarea, before the next key is handled. A frame later, a fast typist's keys would land before it.
  const pendingSelection = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    const selection = pendingSelection.current;
    if (!selection || !area.current || area.current.value !== value) return;
    pendingSelection.current = null;
    area.current.setSelectionRange(...selection);
  }, [value]);
  const edit = (next: string, selectionStart: number, selectionEnd = selectionStart) => {
    pendingSelection.current = [selectionStart, selectionEnd];
    onChange(next);
  };

  const refresh = (text: string, caret: number) => {
    if (!suggests || !area.current) return setCompletion(null);
    const result = completeCode(text, caret, language, nodeNames);
    if (!result) return setCompletion(null);
    const lines = text.slice(0, result.from).split("\n");
    const top = PAD_TOP + lines.length * LINE_HEIGHT - area.current.scrollTop;
    const left = (gutter.current?.offsetWidth ?? 0) + Math.max(0, PAD_LEFT + lines[lines.length - 1].length * charWidth(area.current) - area.current.scrollLeft);
    setCompletion({ ...result, options: result.options.slice(0, 30), top, left });
    setActive(0);
  };

  const accept = (index: number) => {
    const option = completion?.options[index];
    if (!completion || !option || !area.current) return;
    const next = value.slice(0, completion.from) + option.apply + value.slice(completion.to);
    setCompletion(null);
    edit(next, completion.from + (option.caret ?? option.apply.length));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (completion) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((index) => (index + step + completion.options.length) % completion.options.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        accept(active);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setCompletion(null);
        return;
      }
    }
    if (readOnly || event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    // Tab indents; with a selection over lines, Shift+Tab outdents. Esc still leaves the field.
    event.preventDefault();
    const { selectionStart: start, selectionEnd: end } = event.currentTarget;
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    if (start === end && !event.shiftKey) {
      edit(`${value.slice(0, start)}${INDENT}${value.slice(end)}`, start + INDENT.length);
      return;
    }
    const block = value.slice(lineStart, end);
    const lines = block.split("\n");
    const changed = event.shiftKey ? lines.map((line) => (line.startsWith(INDENT) ? line.slice(INDENT.length) : line.replace(/^ /, ""))) : lines.map((line) => `${INDENT}${line}`);
    const replaced = changed.join("\n");
    edit(`${value.slice(0, lineStart)}${replaced}${value.slice(end)}`, lineStart, lineStart + replaced.length);
  };

  return (
    <div className="wf-code-wrap">
    <div className="wf-code-editor" style={{ ["--wf-code-rows" as string]: rows }}>
      <div className="wf-code-gutter" ref={gutter} aria-hidden="true">
        {Array.from({ length: lineCount }, (_, index) => <span key={index} className={errorLine === index + 1 ? "is-error" : undefined}>{index + 1}</span>)}
      </div>
      <div className="wf-code-body">
        {errorLine !== undefined && errorLine <= lineCount && (
          <div className="wf-code-error-line" aria-hidden="true" style={{ top: PAD_TOP + (errorLine - 1) * LINE_HEIGHT - scroll.top }} />
        )}
        <div className="wf-code-layer" ref={layer} aria-hidden="true">
          {prismReady && language !== "text" ? (
            <SyntaxHighlighter
              language={language}
              useInlineStyles={false}
              PreTag="div"
              CodeTag="span"
              customStyle={{ margin: 0, padding: 0, border: 0, background: "transparent", backgroundColor: "transparent", overflow: "visible", fontFamily: "inherit", fontSize: "inherit", lineHeight: "inherit", whiteSpace: "pre", textShadow: "none" }}
              codeTagProps={{ style: { fontFamily: "inherit", fontSize: "inherit", lineHeight: "inherit", whiteSpace: "pre", textShadow: "none", background: "transparent" } }}
            >
              {`${value}\n`}
            </SyntaxHighlighter>
          ) : (
            <div className="wf-code-plain">{`${value}\n`}</div>
          )}
        </div>
        <textarea
          ref={area}
          id={id}
          className="wf-code-input"
          value={value}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          readOnly={readOnly}
          aria-label={label}
          role={suggests ? "combobox" : undefined}
          aria-autocomplete={suggests ? "list" : undefined}
          aria-expanded={suggests ? Boolean(completion) : undefined}
          onChange={(event) => {
            onChange(event.target.value);
            refresh(event.target.value, event.target.selectionStart ?? event.target.value.length);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => window.setTimeout(() => setCompletion(null), 120)}
          onScroll={(event) => {
            const { scrollTop, scrollLeft } = event.currentTarget;
            if (layer.current) layer.current.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
            if (gutter.current) gutter.current.style.transform = `translateY(${-scrollTop}px)`;
            if (errorLine !== undefined) setScroll({ top: scrollTop, left: scrollLeft });
            setCompletion(null);
          }}
        />
      </div>
    </div>
    {completion && (
      <ul className="wf-complete wf-code-complete" role="listbox" style={{ top: completion.top, left: completion.left }}>
        {completion.options.map((option, index) => (
          <li key={`${option.label}:${index}`} role="option" aria-selected={index === active} className={index === active ? "is-on" : ""}
            onMouseDown={(event) => {
              event.preventDefault();
              accept(index);
            }}>
            <span className="wf-complete-label">{option.label}</span>
            {option.detail && <span className="wf-complete-detail">{option.detail}</span>}
          </li>
        ))}
      </ul>
    )}
    </div>
  );
}
