import type { ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";

/**
 * A small action under a message: an icon and a label, which a narrow phone drops
 * (`.message-action-label`, app/globals.css) while the title stays. `highlighted` draws it in the
 * accent colour, as a copied message's or a running fork's; `visible: false` fades it out until
 * the message is hovered.
 */
export function MessageActionButton({ icon, label, title, onClick, highlighted = false, disabled = false, strong = false, visible, ariaLabel }: {
  icon: ReactNode;
  label: string;
  title: string;
  onClick?: () => void;
  highlighted?: boolean;
  disabled?: boolean;
  strong?: boolean;
  visible?: boolean;
  ariaLabel?: string;
}) {
  const hoverable = !highlighted && !disabled;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      style={{
        display: "flex", alignItems: "center", gap: 4,
        padding: "3px 8px", height: 22,
        background: "none", border: "none",
        borderRadius: 5,
        color: highlighted ? "var(--accent)" : "var(--text-dim)",
        cursor: disabled ? "not-allowed" : "pointer",
        fontSize: 11, fontWeight: strong ? 500 : 400,
        whiteSpace: "nowrap",
        ...(visible === undefined
          ? { transition: "color 0.12s" }
          : { opacity: visible ? 1 : 0, pointerEvents: visible ? "auto" : "none", transition: "opacity 0.12s, color 0.12s" }),
      }}
      onMouseEnter={(e) => { if (hoverable) e.currentTarget.style.color = "var(--accent)"; }}
      onMouseLeave={(e) => { if (hoverable) e.currentTarget.style.color = "var(--text-dim)"; }}
    >
      {icon}
      <span className="message-action-label">{label}</span>
    </button>
  );
}

/** "Copy", and a tick with "Copied" for a moment after it copied. */
export function CopyMessageButton({ copied, onCopy, visible }: { copied: boolean; onCopy: () => void; visible?: boolean }) {
  const { t } = useI18n();
  return (
    <MessageActionButton
      icon={copied ? <CheckIcon /> : <CopyIcon />}
      label={copied ? t("i18n.copied") : t("i18n.copy")}
      title={t("i18n.copyMessage")}
      onClick={onCopy}
      highlighted={copied}
      visible={visible}
    />
  );
}

function ActionIcon({ children, strokeWidth = 1.8 }: { children: ReactNode; strokeWidth?: number }) {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

function CopyIcon() {
  return (
    <ActionIcon>
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </ActionIcon>
  );
}

function CheckIcon() {
  return <ActionIcon><polyline points="20 6 9 17 4 12" /></ActionIcon>;
}

export function EditFromHereIcon() {
  return (
    <ActionIcon>
      <polyline points="15 10 20 15 15 20" />
      <path d="M4 4v7a4 4 0 0 0 4 4h12" />
    </ActionIcon>
  );
}

export function CancelIcon() {
  return <ActionIcon strokeWidth={2}><path d="M6 6l12 12M18 6L6 18" /></ActionIcon>;
}

export function ForkIcon() {
  return (
    <ActionIcon>
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </ActionIcon>
  );
}
