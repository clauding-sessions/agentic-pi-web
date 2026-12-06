// A session's own sandbox folders (T8.1/9), opened from the composer's sandbox
// menu: granted for this session only, on top of Settings › Sandbox's, and
// held to the same rules (pi's and Pi2Web's folders stay hidden, sensitive
// places read-only). Saved with set_sandbox, or with a new session's start.
import { useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import type { FolderAccess, SessionFolder } from "@/lib/settings/sandbox";
import { BrowseFolderButton } from "./BrowseFolderButton";
import { panelSurfaceStyle } from "./directory-picker/PickerStyle";
import { ConfigButton } from "./settings-ui/ConfigControls";

const ACCESS: readonly FolderAccess[] = ["read", "write"];
const MAX_FOLDERS = 20;

interface Props {
  folders: readonly SessionFolder[];
  onSave: (folders: SessionFolder[]) => void;
  onClose: () => void;
}

const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

export function SandboxSessionFolders({ folders, onSave, onClose }: Props) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<SessionFolder[]>(() => folders.map((folder) => ({ ...folder })));
  const update = (index: number, next: Partial<SessionFolder>) => setDraft((current) => current.map((folder, i) => (i === index ? { ...folder, ...next } : folder)));
  const add = (path: string) => setDraft((current) => (current.length < MAX_FOLDERS ? [...current, { path, access: "read" }] : current));
  const cleaned = draft.map((folder) => ({ path: trimSlash(folder.path.trim()), access: folder.access })).filter((folder) => folder.path !== "");
  const invalid = cleaned.some((folder) => !folder.path.startsWith("/") || folder.path === "/");

  return createPortal(
    <div
      className="sandbox-session-backdrop"
      onKeyDown={(event) => {
        // The folder picker is a portal of its own: its Escape closes only the picker.
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.stopPropagation();
        if (event.key === "Escape") onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("sandbox.sessionFolders")} className="sandbox-session-dialog" style={panelSurfaceStyle}>
        <h3 className="settings-general-heading">{t("sandbox.sessionFolders")}</h3>
        <p className="settings-general-description">{t("sandbox.sessionFoldersDescription")}</p>
        <div className="sandbox-rows" role="table" aria-label={t("sandbox.sessionFolders")}>
          {draft.map((folder, index) => (
            <div key={index} className="sandbox-row sandbox-session-folder" role="row">
              <input className="sandbox-path" value={folder.path} aria-label={t("sandbox.folderPath")} placeholder={t("sandbox.folderPath")} onChange={(event) => update(index, { path: event.target.value })} />
              <select value={folder.access} aria-label={t("sandbox.access")} onChange={(event) => update(index, { access: event.target.value as FolderAccess })}>
                {ACCESS.map((access) => <option key={access} value={access}>{t(`sandbox.access.${access}`)}</option>)}
              </select>
              <BrowseFolderButton initialPath={folder.path} onPick={(path) => update(index, { path })} />
              <ConfigButton size="small" variant="ghost" aria-label={t("sandbox.removeFolder")} title={t("sandbox.removeFolder")} onClick={() => setDraft((current) => current.filter((_, i) => i !== index))}>×</ConfigButton>
            </div>
          ))}
        </div>
        <div className="permissions-actions">
          <ConfigButton size="small" disabled={draft.length >= MAX_FOLDERS} onClick={() => add("")}>{t("sandbox.addFolder")}</ConfigButton>
          <span className="sandbox-session-spacer" />
          <ConfigButton size="small" variant="ghost" onClick={onClose}>{t("i18n.cancel")}</ConfigButton>
          <ConfigButton
            size="small"
            variant="primary"
            disabled={invalid}
            onClick={() => {
              onSave(cleaned);
              onClose();
            }}
          >
            {t("sandbox.save")}
          </ConfigButton>
        </div>
      </div>
    </div>,
    document.body,
  );
}
