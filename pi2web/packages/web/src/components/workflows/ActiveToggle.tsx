"use client";

// [agentic-fork] The Active switch of a workflow (09-ui.md §2.1, §3.1): list rows and the editor
// header. A failed activation stays off and reports its message to the caller.

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { Spinner } from "./icons";

export function ActiveToggle({ active, disabled, onToggle, label }: { active: boolean; disabled?: boolean; label?: string; onToggle: (next: boolean) => Promise<void> }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const text = active ? t("workflows.active.on") : t("workflows.active.off");
  return (
    <label className={`wf-active${active ? " is-on" : ""}`} title={label ?? text}>
      {busy && <Spinner size={12} />}
      <span className="wf-active-text">{text}</span>
      <span className="wf-switch">
        <input
          type="checkbox"
          role="switch"
          checked={active}
          disabled={disabled || busy}
          aria-label={label ?? t("workflows.active.label")}
          onChange={(event) => {
            setBusy(true);
            void onToggle(event.target.checked).finally(() => setBusy(false));
          }}
        />
        <span className="wf-switch-track" aria-hidden="true" />
      </span>
    </label>
  );
}
