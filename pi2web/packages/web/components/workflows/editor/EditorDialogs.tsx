// [agentic-fork] The editor's small dialogs: leaving with unsaved changes (Save, Discard, Cancel;
// 09-ui.md §2.3), renaming a node, and the keyboard shortcuts.
import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { SHORTCUT_TABLE } from "@/lib/workflows/client/shortcuts";
import { Spinner, WfIcon } from "../icons";

export function LeaveDialog({ saving, onAnswer, onSave }: { saving: boolean; onAnswer: (leave: boolean) => void; onSave: () => void }) {
  const { t } = useI18n();
  return (
    <div className="wf-modal-backdrop">
      <div className="wf-dialog" role="alertdialog" aria-modal="true" aria-labelledby="wf-leave-title" onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onAnswer(false);
        }
      }}>
        <h2 id="wf-leave-title">{t("workflows.editor.leaveTitle")}</h2>
        <p className="wf-muted">{t("workflows.editor.confirmLeave")}</p>
        <div className="wf-row wf-dialog-actions">
          <button type="button" className="wf-btn wf-btn-ghost" onClick={() => onAnswer(false)}>{t("workflows.cancel")}</button>
          <span className="wf-spacer" />
          <button type="button" className="wf-btn" onClick={() => onAnswer(true)}>{t("workflows.editor.discard")}</button>
          <button type="button" className="wf-btn wf-btn-primary" autoFocus disabled={saving} onClick={onSave}>{saving && <Spinner size={14} />} {t("workflows.save")}</button>
        </div>
      </div>
    </div>
  );
}

export function RenameDialog({ name, onRename, onClose }: { name: string; onRename: (name: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState(name);
  return (
    <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form className="wf-dialog" role="dialog" aria-modal="true" aria-label={t("workflows.menu.rename")} onSubmit={(event) => {
        event.preventDefault();
        onRename(value);
      }} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}>
        <h2>{t("workflows.menu.rename")}</h2>
        <input className="wf-input" autoFocus value={value} onChange={(event) => setValue(event.target.value)} onFocus={(event) => event.target.select()} aria-label={t("workflows.ndv.name")} />
        <div className="wf-row wf-dialog-actions">
          <button type="button" className="wf-btn wf-btn-ghost" onClick={onClose}>{t("workflows.cancel")}</button>
          <button type="submit" className="wf-btn wf-btn-primary" disabled={!value.trim()}>{t("workflows.menu.rename")}</button>
        </div>
      </form>
    </div>
  );
}

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="wf-dialog wf-help" role="dialog" aria-modal="true" aria-label={t("workflows.editor.shortcuts")} onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}>
        <header className="wf-row">
          <h2>{t("workflows.editor.shortcuts")}</h2>
          <span className="wf-spacer" />
          <button type="button" className="wf-icon-btn" autoFocus onClick={onClose} aria-label={t("workflows.close")}><WfIcon name="x" size={16} /></button>
        </header>
        <table className="wf-table">
          <tbody>
            {SHORTCUT_TABLE.map(([keys, label]) => (
              <tr key={label}>
                <td><kbd>{mac ? keys.replace(/Ctrl/g, "⌘") : keys}</kbd></td>
                <td>{t(label)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
