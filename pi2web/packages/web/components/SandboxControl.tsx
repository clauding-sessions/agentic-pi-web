// The composer's sandbox switch (T8.1): off, on without network, on with
// network; the bridge's state (unavailable, with its reason), the project's
// choice for new sessions, and the session's own folders (T8.1/9,
// SandboxSessionFolders). Styled like the tool preset menu next to it.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SandboxControlState } from "@/hooks/useSessionSandbox";
import type { SandboxChoice } from "@pi2web/shared/sandbox-project";
import { SandboxSessionFolders } from "./SandboxSessionFolders";

interface Props extends SandboxControlState {
  disabled: boolean;
  isMobile: boolean;
  controlSize: number;
  showLabel: boolean;
}

type Option = "off" | "offline" | "online";

const CHOICES: Record<Option, SandboxChoice> = {
  off: { enabled: false, network: true },
  offline: { enabled: true, network: false },
  online: { enabled: true, network: true },
};

const optionOf = (choice: SandboxChoice): Option => (!choice.enabled ? "off" : choice.network ? "online" : "offline");

const WARNING = "var(--warning)";

export function SandboxControl({ sandbox, changing, error, disabled, projectChoice, onChange, onChangeFolders, onSaveProjectChoice, remote, isMobile, controlSize, showLabel }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const current = optionOf(sandbox);
  const unavailable = sandbox.enabled && sandbox.state === "unavailable";
  const label = unavailable ? t("sandbox.unavailable") : t(`sandbox.option.${current}`);
  const color = unavailable || error ? WARNING : sandbox.enabled ? "var(--accent)" : "var(--text-muted)";
  const blocked = disabled || changing;
  const differsFromProject = !remote && projectChoice !== null && optionOf(projectChoice) !== current;

  const row: CSSProperties = {
    display: "flex", alignItems: "center", gap: 8,
    width: "100%", padding: "7px 12px",
    border: "none", cursor: "pointer", fontSize: 12, textAlign: "left", whiteSpace: "nowrap",
  };

  return (
    <div ref={rootRef} style={{ position: isMobile ? "static" : "relative" }}>
      <button
        type="button"
        onClick={() => !blocked && setOpen((value) => !value)}
        disabled={blocked}
        title={error ?? `${t("sandbox.title")}: ${label}`}
        aria-label={t("sandbox.change")}
        aria-expanded={open}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          padding: isMobile ? "0 10px" : "8px 12px",
          height: controlSize,
          background: open ? "var(--bg-hover)" : "none",
          border: "none", borderRadius: 9,
          color,
          cursor: blocked ? "not-allowed" : "pointer",
          fontSize: 12,
          opacity: blocked ? 0.5 : 1,
          transition: "background 0.12s, color 0.12s",
        }}
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill={sandbox.enabled ? "currentColor" : "none"} fillOpacity={sandbox.enabled ? 0.15 : 0} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 3 4 6v6c0 5 3.4 8.4 8 9 4.6-.6 8-4 8-9V6l-8-3Z" />
          {unavailable && <path d="M12 8v5M12 16.5h.01" />}
        </svg>
        {showLabel && <span style={{ whiteSpace: "nowrap" }}>{label}</span>}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={t("sandbox.title")}
          style={{
            position: "absolute", bottom: "calc(100% + 6px)", right: 0,
            maxWidth: isMobile ? "calc(100vw - 16px)" : 340,
            zIndex: 100, background: "var(--bg)", border: "1px solid var(--border)",
            borderRadius: 8, boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
            overflow: "hidden", minWidth: 200,
          }}
        >
          {(Object.keys(CHOICES) as Option[]).map((option) => {
            const active = option === current;
            return (
              <button
                key={option}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  setOpen(false);
                  if (!active) onChange(CHOICES[option]);
                }}
                style={{ ...row, background: active ? "var(--bg-selected)" : "none", color: active ? "var(--text)" : "var(--text-muted)", fontWeight: active ? 600 : 400 }}
              >
                {active
                  ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
                  : <span style={{ width: 10, flexShrink: 0 }} />}
                <span style={{ flex: 1 }}>{t(`sandbox.option.${option}`)}</span>
                <span style={{ fontSize: 11, color: "var(--text-dim)", marginLeft: 8 }}>{t(`sandbox.option.${option}.description`)}</span>
              </button>
            );
          })}
          {error && (
            <p role="alert" style={{ margin: 0, padding: "7px 12px", borderTop: "1px solid var(--border)", fontSize: 11, color: WARNING, whiteSpace: "normal" }}>
              {error}
            </p>
          )}
          {unavailable && sandbox.reason && (
            <p role="status" style={{ margin: 0, padding: "7px 12px", borderTop: "1px solid var(--border)", fontSize: 11, color: WARNING, whiteSpace: "normal" }}>
              {sandbox.reason}
            </p>
          )}
          {!remote && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                setFoldersOpen(true);
              }}
              style={{ ...row, borderTop: "1px solid var(--border)", background: "none", color: "var(--text-muted)" }}
            >
              <span style={{ width: 10, flexShrink: 0 }} />
              <span style={{ flex: 1 }}>{t("sandbox.sessionFolders")}</span>
              {sandbox.folders?.length ? <span style={{ fontSize: 11, color: "var(--text-dim)", marginLeft: 8 }}>{sandbox.folders.length}</span> : null}
            </button>
          )}
          {differsFromProject && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onSaveProjectChoice({ enabled: sandbox.enabled, network: sandbox.network });
              }}
              style={{ ...row, borderTop: "1px solid var(--border)", background: "none", color: "var(--text-muted)" }}
            >
              <span style={{ width: 10, flexShrink: 0 }} />
              {t("sandbox.saveProjectChoice")}
            </button>
          )}
        </div>
      )}
      {foldersOpen && <SandboxSessionFolders folders={sandbox.folders ?? []} onSave={onChangeFolders} onClose={() => setFoldersOpen(false)} />}
    </div>
  );
}
