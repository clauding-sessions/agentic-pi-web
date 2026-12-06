// Settings › add panes (skills, plugins, MCP servers): a heading with an optional catalog link, the
// save target, a source box that takes a pasted line or several, and examples to start from.
import { type ClipboardEvent, type ReactNode, useEffect, useRef } from "react";
import { addSourceKeySubmits } from "@/lib/settings/settings-ui";
import { ConfigDetailStack, ConfigDetailTitle, ConfigField } from "../SettingsUi";

/** A catalog an add pane installs from: its address, its label, and an optional icon before the label. */
export interface ConfigAddSourceCatalog {
  href: string;
  label: string;
  icon?: ReactNode;
}

/**
 * The top of every add pane: its title, the catalogs it installs from as
 * links at the right of the title, and where the result is saved (a
 * `ConfigSaveTarget`) under both.
 */
export function ConfigAddSourceHeading({
  title,
  catalogs,
  target,
}: {
  title: string;
  catalogs: readonly ConfigAddSourceCatalog[];
  target: ReactNode;
}) {
  return (
    <div className="config-add-source-heading">
      <div className="config-add-source-title-row">
        <ConfigDetailTitle>{title}</ConfigDetailTitle>
        <span className="config-add-source-catalogs">
          {catalogs.map((catalog) => (
            <a key={catalog.href} href={catalog.href} target="_blank" rel="noopener noreferrer" className="config-add-source-catalog">
              {catalog.icon}
              {catalog.label}
            </a>
          ))}
        </span>
      </div>
      {target}
    </div>
  );
}

/** An example the add form offers: its text, or its text beside what it is (a format, a client). */
export type ConfigAddSourceExample = string | { label: string; value: string };

/**
 * The add form of a list-detail panel: its heading (`ConfigAddSourceHeading`:
 * the title, the catalog links, where the result is saved), one source box, the
 * caller's controls (at least the submit button) as `children`, and examples
 * that fill the box. Enter submits while `canSubmit` holds; `normalizeValue` rewrites a
 * paste or the box on blur, e.g. to drop a pasted `pi install` prefix.
 *
 * `multiline` makes the box a textarea for pasting a whole config: Enter
 * inserts a line break and Cmd/Ctrl+Enter submits (never while an input method
 * composes), the paste-box rule. The box takes focus on mount except on a
 * coarse pointer, where a phone keyboard would cover what the panel says; the
 * single-line box keeps taking it everywhere.
 */
export function ConfigAddSourcePanel({
  title,
  catalogs,
  target,
  inputLabel,
  inputId,
  placeholder,
  value,
  canSubmit,
  normalizeValue,
  onValueChange,
  onSubmit,
  examplesLabel,
  examples,
  error,
  multiline = false,
  children,
}: {
  title: string;
  catalogs: readonly ConfigAddSourceCatalog[];
  /** Where the result is saved: a `ConfigSaveTarget`. */
  target: ReactNode;
  inputLabel: string;
  inputId?: string;
  placeholder: string;
  value: string;
  canSubmit: boolean;
  normalizeValue?: (value: string) => string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  examplesLabel: string;
  examples: readonly ConfigAddSourceExample[];
  error?: string | null;
  /** A textarea instead of one line: Enter adds a line, Cmd/Ctrl+Enter submits. */
  multiline?: boolean;
  children?: ReactNode;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!multiline) {
      inputRef.current?.focus();
      return;
    }
    if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) return;
    textareaRef.current?.focus();
  }, [multiline]);

  const onPaste = (event: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (!normalizeValue) return;
    const pasted = event.clipboardData.getData("text");
    const normalized = normalizeValue(pasted);
    if (normalized === pasted) return;
    event.preventDefault();
    onValueChange(normalized);
  };

  return (
    <ConfigDetailStack className="is-fill">
      <ConfigAddSourceHeading
        title={title}
        catalogs={catalogs}
        target={target}
      />

      <ConfigField label={inputLabel}>
        {multiline ? (
          <textarea
            id={inputId}
            ref={textareaRef}
            value={value}
            aria-label={inputLabel}
            className="config-add-source-input is-multiline"
            placeholder={placeholder}
            rows={5}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => onValueChange(event.target.value)}
            onPaste={onPaste}
            onBlur={(event) => {
              if (normalizeValue) onValueChange(normalizeValue(event.currentTarget.value));
            }}
            onKeyDown={(event) => {
              if (!addSourceKeySubmits(event)) return;
              event.preventDefault();
              if (canSubmit) onSubmit();
            }}
          />
        ) : (
          <input
            id={inputId}
            ref={inputRef}
            value={value}
            aria-label={inputLabel}
            className="config-add-source-input"
            placeholder={placeholder}
            onChange={(event) => onValueChange(event.target.value)}
            onPaste={onPaste}
            onBlur={(event) => {
              if (normalizeValue) onValueChange(normalizeValue(event.currentTarget.value));
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" && canSubmit) onSubmit();
            }}
          />
        )}
      </ConfigField>

      {children}

      {examples.length > 0 && (
        <div className="config-add-source-examples">
          <div className="config-add-source-examples-label">{examplesLabel}</div>
          <div className="config-add-source-example-list">
            {examples.map((example) => typeof example === "string" ? (
              <button
                key={example}
                type="button"
                className="config-add-source-example"
                onClick={() => onValueChange(example)}
              >
                {example}
              </button>
            ) : (
              <button
                key={example.value}
                type="button"
                className="config-add-source-example has-label"
                onClick={() => onValueChange(example.value)}
              >
                <span className="config-add-source-example-label">{example.label}</span>
                <span className="config-add-source-example-value">{example.value}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="config-add-source-error">
          {error}
        </div>
      )}
    </ConfigDetailStack>
  );
}
