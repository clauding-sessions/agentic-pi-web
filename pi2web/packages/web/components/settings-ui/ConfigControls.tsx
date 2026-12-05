// Settings controls: the button system, the switch, the footer's status line, and the notice that
// offers to trust a project.
import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { ConfigNotice } from "../SettingsUi";

/** The button system's variants and sizes (app/design/controls.css): small 28px, default 32px, large 40px; 44px on touch. */
export type ConfigButtonVariant = "primary" | "secondary" | "danger" | "ghost";

export type ConfigButtonSize = "small" | "default" | "large";

/**
 * Says why a panel's project resources are not loaded. The trust button
 * appears only when the caller can act on it, so the panel never offers a
 * button that does nothing.
 */
export function ConfigTrustNotice({
  id,
  message,
  trustLabel,
  trusting = false,
  onTrust,
}: {
  id?: string;
  message: string;
  trustLabel?: string;
  trusting?: boolean;
  onTrust?: () => void;
}) {
  return (
    <ConfigNotice
      id={id}
      action={onTrust && trustLabel ? (
        <ConfigButton size="small" onClick={onTrust} disabled={trusting}>
          {trustLabel}
        </ConfigButton>
      ) : undefined}
    >
      {message}
    </ConfigNotice>
  );
}

/**
 * A footer's one-line status. With `details` the summary opens a visible
 * list, so diagnostics are readable on a touch screen instead of hiding in a
 * tooltip.
 */
export function ConfigFooterStatus({
  summary,
  tone = "default",
  details,
}: {
  summary: ReactNode;
  tone?: "default" | "warning" | "error";
  details?: readonly ReactNode[];
}) {
  const className = `config-footer-status-summary${tone === "default" ? "" : ` is-${tone}`}`;
  if (!details?.length) return <span className={className}>{summary}</span>;
  return (
    <details className="config-footer-status-details">
      <summary className={className}>{summary}</summary>
      <ul className="config-footer-status-list">
        {details.map((detail, index) => (
          <li key={index}>{detail}</li>
        ))}
      </ul>
    </details>
  );
}

/** A button; `ref` reaches it (a prop since React 19), so a panel can move focus to it. */
export function ConfigButton({
  variant = "secondary",
  size = "default",
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ConfigButtonVariant; size?: ConfigButtonSize; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type="button"
      {...props}
      className={[
        "config-button",
        `config-button-${variant}`,
        `config-button-${size}`,
        className,
      ].filter(Boolean).join(" ")}
    >
      {children}
    </button>
  );
}

export function ConfigSwitch({
  checked,
  disabled = false,
  loading = false,
  size = "default",
  label,
  describedBy,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  loading?: boolean;
  size?: "default" | "small";
  label: string;
  /** The id of visible text about the switch, such as why it is disabled; never only its tooltip. */
  describedBy?: string;
  onChange: (checked: boolean) => void;
}) {
  const inactive = disabled || loading;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-busy={loading || undefined}
      aria-label={label}
      aria-describedby={describedBy}
      title={label}
      disabled={inactive}
      className={`config-switch${size === "small" ? " is-small" : ""}${loading ? " is-loading" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="config-switch-knob" aria-hidden="true" />
    </button>
  );
}
