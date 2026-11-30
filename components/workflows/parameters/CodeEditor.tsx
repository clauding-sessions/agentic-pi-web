"use client";

// [agentic-fork] The editor of `code` and `json` parameters (Code node, JSON fields): a textarea over
// a Prism rendering of the same text, with line numbers and Tab indentation. Pi Web already ships
// Prism (react-syntax-highlighter's PrismLight, languages loaded on demand), so no editor library is
// added; the textarea keeps native undo, IME, selection and mobile keyboards. Tokens are coloured by
// class from the theme tokens in workflows.css (no inline Prism theme: it would not follow the theme).

import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import { useMemo, useRef, type KeyboardEvent } from "react";
import { usePrismLanguages } from "@/hooks/usePrismLanguages";

const INDENT = "  ";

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
  const lineCount = useMemo(() => value.split("\n").length, [value]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly || event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    // Tab indents; with a selection over lines, Shift+Tab outdents. Esc still leaves the field.
    event.preventDefault();
    const area = event.currentTarget;
    const { selectionStart: start, selectionEnd: end } = area;
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    if (start === end && !event.shiftKey) {
      const next = `${value.slice(0, start)}${INDENT}${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => area.setSelectionRange(start + INDENT.length, start + INDENT.length));
      return;
    }
    const block = value.slice(lineStart, end);
    const lines = block.split("\n");
    const changed = event.shiftKey ? lines.map((line) => (line.startsWith(INDENT) ? line.slice(INDENT.length) : line.replace(/^ /, ""))) : lines.map((line) => `${INDENT}${line}`);
    const replaced = changed.join("\n");
    onChange(`${value.slice(0, lineStart)}${replaced}${value.slice(end)}`);
    requestAnimationFrame(() => area.setSelectionRange(lineStart, lineStart + replaced.length));
  };

  return (
    <div className="wf-code-editor" style={{ ["--wf-code-rows" as string]: rows }}>
      <div className="wf-code-gutter" ref={gutter} aria-hidden="true">
        {Array.from({ length: lineCount }, (_, index) => <span key={index}>{index + 1}</span>)}
      </div>
      <div className="wf-code-body">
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
          id={id}
          className="wf-code-input"
          value={value}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="off"
          readOnly={readOnly}
          aria-label={label}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          onScroll={(event) => {
            const { scrollTop, scrollLeft } = event.currentTarget;
            if (layer.current) layer.current.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
            if (gutter.current) gutter.current.style.transform = `translateY(${-scrollTop}px)`;
          }}
        />
      </div>
    </div>
  );
}
