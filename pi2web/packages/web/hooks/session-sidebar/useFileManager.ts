// The OS file manager (Explorer, Finder, …): a project's "Open in Finder" and
// a file row's "Show in Finder". Only the server can raise its window, and
// only for a browser on that same machine.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { openInFileManager as openInFileManagerOf, readFileManager, type FileManagerAvailability } from "@/lib/api/folders";
import { errorMessage } from "@/lib/errors";

// Server error codes with a translation; any other code is shown verbatim.
const FILE_MANAGER_ERROR_KEYS: Record<string, string> = {
  remote: "sidebar.openInExplorerRemoteOnly",
  "unsupported-platform": "sidebar.openInExplorerUnsupported",
};

export function useFileManager() {
  const { t } = useI18n();
  const [fileManager, setFileManager] = useState<FileManagerAvailability | null>(null);

  // Only the server can raise a file-manager window, and only when the browser
  // runs on that same machine. Ask it once so the button can pick the right
  // label (Explorer / Finder / generic) and disable itself when unavailable.
  useEffect(() => {
    let cancelled = false;
    readFileManager()
      .then((data) => { if (!cancelled && data) setFileManager(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  /**
   * Opens a folder (`cwd`: a project's menu) or shows a file or folder
   * selected in its own (`reveal`: a file row's menu) in the OS file manager.
   * Resolves the message to show where it was asked, or null.
   */
  const openInFileManager = useCallback(async (request: { cwd: string } | { reveal: string }): Promise<string | null> => {
    try {
      const code = await openInFileManagerOf(request);
      return code === null ? null : t(FILE_MANAGER_ERROR_KEYS[code] ?? code);
    } catch (error) {
      return errorMessage(error);
    }
  }, [t]);

  // Offered only where the server can raise a window for this browser (not
  // from another computer, not on a platform without one).
  const platformName = fileManager?.supported ? fileManager.platform : null;
  const label = t(
    platformName === "darwin"
      ? "sidebar.openInFinder"
      : platformName === "win32"
        ? "sidebar.openInExplorer"
        : "sidebar.openInFileManager",
  );
  const reveal = useMemo(() => platformName === null ? undefined : {
    label: t(
      platformName === "darwin"
        ? "sidebar.showInFinder"
        : platformName === "win32"
          ? "sidebar.showInExplorer"
          : "sidebar.showInFileManager",
    ),
    reveal: (path: string) => openInFileManager({ reveal: path }),
  }, [platformName, openInFileManager, t]);

  return { available: platformName !== null, label, openInFileManager, reveal };
}

export type FileManager = ReturnType<typeof useFileManager>;
