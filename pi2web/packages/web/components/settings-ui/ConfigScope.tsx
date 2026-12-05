// Settings blocks for where something is saved: a row's scope tag, the scope switch, and the save
// target of an add pane (the switch with the path it writes to).
import { Fragment, type ReactNode, useId } from "react";

/** Where a row lives (`global`, `project`, …); a project scope is tinted. */
export function ConfigScopeTag({ scope, children }: { scope: string; children: ReactNode }) {
  return (
    <span className={`config-scope-tag${scope === "project" ? " is-project" : ""}`}>
      {children}
    </span>
  );
}

export interface ConfigScopeOption<S extends string> {
  value: S;
  label: string;
  disabled?: boolean;
}

/**
 * Chooses the scope something is written to. Why an option is unavailable is
 * shown as text under the control, never only as a tooltip, which a touch
 * screen cannot show. `children` share the switch's line (the submit button,
 * where the result goes), so the reason sits under that whole line instead of
 * pulling them out of line with the switch.
 */
export function ConfigScopeSwitch<S extends string>({
  value,
  options,
  label,
  disabledReason,
  size = "default",
  onChange,
  children,
}: {
  value: S;
  options: readonly ConfigScopeOption<S>[];
  /** Names the group for assistive technology. */
  label: string;
  /** Shown while any option is disabled. */
  disabledReason?: string | null;
  size?: "default" | "small";
  onChange: (value: S) => void;
  children?: ReactNode;
}) {
  const reasonId = useId();
  const reason = disabledReason && options.some((option) => option.disabled) ? disabledReason : null;
  return (
    <div className="config-scope-switch-field">
      <div className="config-scope-switch-row">
        <div role="group" aria-label={label} className={`config-scope-switch${size === "small" ? " is-small" : ""}`}>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={option.value === value}
              aria-describedby={option.disabled && reason ? reasonId : undefined}
              disabled={option.disabled}
              className="config-scope-switch-option"
              onClick={() => {
                if (!option.disabled) onChange(option.value);
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
        {children}
      </div>
      {reason && (
        <span id={reasonId} className="config-scope-switch-reason">
          {reason}
        </span>
      )}
    </div>
  );
}

/**
 * A path that may wrap between folders: a break opportunity after each
 * separator, so a narrow pane breaks `~/.pi/agent/agents/` before the file
 * name instead of inside it. A split, not a lookbehind, which Safari 16.2
 * cannot parse.
 */
function pathWithBreaks(path: string): ReactNode[] {
  return path.split(/([\\/])/).map((part, index) => (
    part === "/" || part === "\\" ? <Fragment key={index}>{part}<wbr /></Fragment> : part
  ));
}

/**
 * Where an add or create pane saves: the scope switch and the path that
 * choice writes to, first under the pane's title. A detail pane shows its
 * scope tag and path in that place, so every settings section reads and
 * chooses a scope in the same spot. Why an option is unavailable is visible
 * text under the line; `children` follow it (a Trust button, what saving
 * there means).
 */
export function ConfigSaveTarget<S extends string>({
  value,
  options,
  label,
  path,
  disabledReason,
  onChange,
  children,
}: {
  value: S;
  options: readonly ConfigScopeOption<S>[];
  /** Names the group for assistive technology. */
  label: string;
  /** Where the chosen scope writes, shortened for display; a string wraps between folders. */
  path: ReactNode;
  disabledReason?: string | null;
  onChange: (value: S) => void;
  children?: ReactNode;
}) {
  return (
    <div className="config-save-target">
      <ConfigScopeSwitch
        value={value}
        options={options}
        label={label}
        disabledReason={disabledReason}
        size="small"
        onChange={onChange}
      >
        <span className="config-save-target-path">{typeof path === "string" ? pathWithBreaks(path) : path}</span>
      </ConfigScopeSwitch>
      {children}
    </div>
  );
}
