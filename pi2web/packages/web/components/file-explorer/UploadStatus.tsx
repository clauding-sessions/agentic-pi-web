// Above the tree while an upload runs: a spinner while a dropped folder is read and checked, then
// the upload's progress.
import type { CSSProperties } from "react";
import type { FileUpload } from "@/hooks/file-explorer/useFileUpload";
import { useI18n } from "@/hooks/useI18n";

export function UploadStatus({ upload }: { upload: Pick<FileUpload, "phase" | "progress"> }) {
  const { t } = useI18n();
  const { phase, progress } = upload;
  const uploading = phase === "uploading";
  return (
    <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
      <div role="status" aria-live="polite" aria-label={uploading ? t("files.uploading", { progress }) : t("files.checking")}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 14, color: "var(--text-muted)" }}>
          {uploading ? <UploadIcon /> : (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite" }} aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-5.7-8.4" />
            </svg>
          )}
          {uploading && <span style={{ fontSize: 10 }}>{progress}%</span>}
        </div>
        {uploading && (
          <div style={{ height: 3, marginTop: 4, overflow: "hidden", borderRadius: 2, background: "var(--border)" }}>
            <div style={{ width: `${progress}%`, height: "100%", background: "var(--text-muted)", transition: "width 120ms ease" }} />
          </div>
        )}
      </div>
    </div>
  );
}

export function UploadIcon({ style }: { style?: CSSProperties }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={style}>
      <path d="M12 16V4" />
      <path d="m7 9 5-5 5 5" />
      <path d="M5 20h14" />
    </svg>
  );
}
