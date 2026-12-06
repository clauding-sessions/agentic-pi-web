// A file opened in the panel: images, audio, video and documents get a preview of their own, every other file the
// text viewer (components/file-viewer/). A page hidden for a while lets go of the file's watch.

import { isAudioPath, isDocumentPreviewPath, isImagePath, isVideoPath } from "@/lib/files/file-types";
import { HIDDEN_PAGE_GRACE_MS, usePageHiddenFor } from "@/hooks/usePageHidden";
import { type FileViewerProps } from "@/lib/file-viewer/props";
import { ImageViewer } from "@/components/file-viewer/ImageViewer";
import { AudioViewer } from "@/components/file-viewer/AudioViewer";
import { VideoViewer } from "@/components/file-viewer/VideoViewer";
import { DocumentViewer } from "@/components/file-viewer/DocumentViewer";
import { TextFileViewer } from "@/components/file-viewer/TextFileViewer";

export function FileViewer({
  filePath,
  cwd,
  sourceSessionId,
  onOpenFile,
  onMentionLines,
  onAtMention,
  gitRefreshKey,
  initialDisplayMode,
  initialState,
  initialPage,
  initialLines,
  onStateChange,
  watchEnabled: watchRequested = true,
}: FileViewerProps) {
  // A page hidden past the grace lets go of its file watch (#1283: one browser
  // connection each); the watch's `connected` on return re-reads the file if it
  // changed meanwhile.
  const pageHidden = usePageHiddenFor(HIDDEN_PAGE_GRACE_MS);
  const watchEnabled = watchRequested && !pageHidden;
  if (isImagePath(filePath)) {
    return <ImageViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} watchEnabled={watchEnabled} />;
  }
  if (isAudioPath(filePath)) {
    return <AudioViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} watchEnabled={watchEnabled} />;
  }
  if (isVideoPath(filePath)) {
    return <VideoViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} watchEnabled={watchEnabled} />;
  }
  if (isDocumentPreviewPath(filePath)) {
    return <DocumentViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} initialPage={initialPage} watchEnabled={watchEnabled} />;
  }
  return (
    <TextFileViewer
      filePath={filePath}
      cwd={cwd}
      sourceSessionId={sourceSessionId}
      onOpenFile={onOpenFile}
      onMentionLines={onMentionLines}
      onAtMention={onAtMention}
      gitRefreshKey={gitRefreshKey}
      initialDisplayMode={initialDisplayMode}
      initialState={initialState}
      initialLines={initialLines}
      onStateChange={onStateChange}
      watchEnabled={watchEnabled}
    />
  );
}
