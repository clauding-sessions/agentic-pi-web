// A video file in the viewer: a player, its size and length, reloaded when the file changes.

import { useState } from "react";
import { getFileName, getRelativeFilePath } from "@/lib/files/file-paths";
import { useI18n } from "@/hooks/useI18n";
import { useWatchedPreview } from "@/hooks/file-viewer/useWatchedPreview";
import { type FileViewerProps } from "@/lib/file-viewer/props";
import { usePreviewUrl } from "@/hooks/file-viewer/usePreviewUrl";
import { DownloadLink } from "./DownloadLink";
import { formatDuration, formatSize } from "@/lib/file-viewer/format";

export function VideoViewer({ filePath, cwd, sourceSessionId, watchEnabled = true }: FileViewerProps) {
  const { t } = useI18n();
  const [duration, setDuration] = useState<number | null>(null);
  const { watching, bust, size, error, setError } = useWatchedPreview(filePath, sourceSessionId, watchEnabled, {
    clearShown: () => setDuration(null),
  });

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  const src = usePreviewUrl(filePath, "read", sourceSessionId, bust);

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
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || "video"}</span>
        {duration != null && <span>{formatDuration(duration)}</span>}
        {size != null && <span>{formatSize(size)}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "var(--success)" : "var(--text-dim)" }}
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
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />
      </div>
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
          minHeight: 0,
        }}
      >
        <div style={{ width: "min(960px, 100%)", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: 0 }}>
          {error && (
            <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 12, textAlign: "center" }}>
              {error}
            </div>
          )}
          <video
            key={src}
            controls
            playsInline
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError(t("files.videoLoadFailed"))}
            style={{ maxWidth: "100%", maxHeight: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}
