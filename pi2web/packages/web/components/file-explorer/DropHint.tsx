// While something is dragged over the explorer: where it would land. Pinned to the panel's
// bottom: at the top it pushed every row down as a drag came in, so the row under the pointer
// changed. The auto margin keeps it there below a short tree (sticky alone left it right under the
// last row, moving down as hovered folders opened); sticky keeps it in view below a long one.
// Drags pass through it to the row it covers.
import { useI18n } from "@/hooks/useI18n";
import { getFileName, getRelativeFilePath } from "@/lib/files/file-paths";
import { UploadIcon } from "./UploadStatus";

export function DropHint({ cwd, targetPath, moving }: { cwd: string; targetPath: string | null; moving: boolean }) {
  const { t } = useI18n();
  const directory = targetPath ? (getRelativeFilePath(targetPath, cwd) || targetPath) : (getFileName(cwd) || cwd);
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "sticky",
        bottom: 0,
        zIndex: 1,
        marginTop: "auto",
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "6px 8px",
        borderTop: "1px solid var(--border)",
        background: "var(--bg-panel)",
        fontSize: 11,
        color: "var(--accent)",
        userSelect: "none",
        pointerEvents: "none",
      }}
    >
      <UploadIcon style={{ flexShrink: 0 }} />
      {t(moving ? "files.dropToMove" : "files.dropToUpload", { directory })}
    </div>
  );
}
