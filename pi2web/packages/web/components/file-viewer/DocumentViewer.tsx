// A PDF (at the page a link named) or a DOCX preview in the viewer, reloaded when the file changes.

import { DOCX_PREVIEW_MAX_BYTES, getFileExt } from "@/lib/files/file-types";
import { getFileName, getRelativeFilePath } from "@/lib/files/file-paths";
import { useI18n } from "@/hooks/useI18n";
import { useWatchedPreview } from "@/hooks/file-viewer/useWatchedPreview";
import { type FileViewerProps } from "@/lib/file-viewer/props";
import { usePreviewUrl } from "@/hooks/file-viewer/usePreviewUrl";
import { DownloadLink } from "./DownloadLink";
import { formatSize } from "@/lib/file-viewer/format";

export function DocumentViewer({ filePath, cwd, sourceSessionId, initialPage, watchEnabled = true }: FileViewerProps) {
  const { t } = useI18n();
  const ext = getFileExt(filePath);
  const isPdf = ext === "pdf";
  const { watching, bust, size, error } = useWatchedPreview(filePath, sourceSessionId, watchEnabled, {
    readOnOpen: true,
    sizeError: (bytes) => !isPdf && bytes > DOCX_PREVIEW_MAX_BYTES ? "DOCX too large for preview (>10MB)" : null,
  });

  const pageFragment = isPdf && initialPage && initialPage > 0 ? `#page=${initialPage}` : "";
  const previewUrl = `${usePreviewUrl(filePath, isPdf ? "read" : "preview", sourceSessionId, bust)}${pageFragment}`;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext === "docx" ? "docx preview" : "pdf"}</span>
        {size != null && <span>{formatSize(size)}</span>}
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "var(--success)" : "var(--text-dim)", flexShrink: 0 }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "var(--success)" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0, background: "var(--bg-panel)" }}>
        {error ? (
          <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, color: "var(--danger)", fontSize: 13, textAlign: "center" }}>
            {error}
          </div>
        ) : (
          <iframe
            key={previewUrl}
            src={previewUrl}
            sandbox={isPdf ? undefined : "allow-same-origin"}
            title={t("i18n.previewFile", { file: getFileName(filePath) })}
            style={{ width: "100%", height: "100%", border: "none", background: isPdf ? "var(--bg)" : "#eef1f5" }}
          />
        )}
      </div>
    </div>
  );
}
