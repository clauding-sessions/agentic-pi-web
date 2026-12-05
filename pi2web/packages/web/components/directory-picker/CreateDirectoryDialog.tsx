// The picker's New folder dialog: a name for a folder inside the listed one, Create, Cancel. The picker opens the new folder rather
// than selecting it, so "Select this folder" stays the picker's only commit point and nested folders are made the
// same way.

import { useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { createChildDirectory } from "@/lib/api/folders";
import { errorMessage } from "@/lib/errors";
import { panelSurfaceStyle, primaryActionStyle, secondaryActionStyle, textInputStyle } from "./PickerStyle";

export function CreateDirectoryDialog({ parentPath, onCreated, onClose }: {
  /** The listed folder the new one goes into. */
  parentPath: string;
  onCreated: (path: string) => void | Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [directoryName, setDirectoryName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const createBackdropPressRef = useRef(false);

  const closeCreateDialog = () => {
    if (creating) return;
    onClose();
  };

  const handleCreateDirectory = async () => {
    const name = directoryName.trim();
    if (!parentPath || !name || creating) return;

    setCreating(true);
    setCreateError(null);
    try {
      const createdPath = await createChildDirectory(parentPath, name);
      onClose();
      await onCreated(createdPath);
    } catch (cause) {
      setCreateError(errorMessage(cause));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      style={{ position: "absolute", inset: 0, zIndex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 12, background: "rgba(0,0,0,0.35)" }}
      onPointerDown={(event) => {
        createBackdropPressRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        const pressedBackdrop = createBackdropPressRef.current;
        createBackdropPressRef.current = false;
        if (pressedBackdrop && event.target === event.currentTarget) closeCreateDialog();
      }}
      onPointerCancel={() => {
        createBackdropPressRef.current = false;
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") closeCreateDialog();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={t("directoryPicker.createDirectory")}
        onSubmit={(event) => {
          event.preventDefault();
          void handleCreateDirectory();
        }}
        style={{ ...panelSurfaceStyle, width: 400, maxWidth: "100%" }}
      >
        <div style={{ padding: "12px 18px", borderBottom: "1px solid var(--border)", color: "var(--text)", fontSize: 15, fontWeight: 700 }}>
          {t("directoryPicker.createDirectory")}
        </div>
        <div style={{ padding: "12px 18px" }}>
          <label htmlFor="new-directory-name" style={{ display: "block", marginBottom: 6, color: "var(--text-muted)", fontSize: 11 }}>
            {t("directoryPicker.directoryName")}
          </label>
          <input
            id="new-directory-name"
            value={directoryName}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            placeholder={t("directoryPicker.directoryNamePlaceholder")}
            onChange={(event) => {
              setDirectoryName(event.target.value);
              setCreateError(null);
            }}
            disabled={creating}
            className="directory-picker-path"
            style={{ ...textInputStyle, width: "100%", boxSizing: "border-box" }}
          />
          {createError && <div style={{ marginTop: 7, color: "var(--danger)", fontSize: 11, lineHeight: 1.35 }}>{createError}</div>}
          <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
            <button
              className="directory-picker-action"
              type="submit"
              disabled={creating || !directoryName.trim()}
              style={{ ...primaryActionStyle, flex: 1, opacity: creating ? 0.65 : 1, cursor: creating || !directoryName.trim() ? "default" : "pointer" }}
            >
              {creating ? t("directoryPicker.creating") : t("directoryPicker.create")}
            </button>
            <button
              className="directory-picker-action"
              type="button"
              onClick={closeCreateDialog}
              disabled={creating}
              style={{ ...secondaryActionStyle, flex: 1, cursor: creating ? "default" : "pointer" }}
            >
              {t("i18n.cancel")}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
