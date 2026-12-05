// The folder picker's listing: the folder shown, its parent, its subfolders and drives, the path field's text, and
// `navigateTo`, which lists another folder (a refused one leaves the list as it was and says why).

import { useCallback, useEffect, useState } from "react";
import { browseDirectories, type DirectoryChoice } from "@/lib/api/folders";
import { errorMessage } from "@/lib/errors";

export function useDirectoryBrowser(initialPath: string | undefined) {
  const [currentPath, setCurrentPath] = useState("");
  const [parentDirectory, setParentDirectory] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState(initialPath ?? "");
  const [directories, setDirectories] = useState<DirectoryChoice[]>([]);
  const [drives, setDrives] = useState<DirectoryChoice[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Resolves to the listed folder's path, or null when it could not be listed.
  const navigateTo = useCallback(async (directory?: string): Promise<string | null> => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await browseDirectories(directory);
      const nextPath = data.path ?? directory ?? "/";
      setCurrentPath(nextPath);
      setParentDirectory(data.parentPath ?? null);
      setPathInput(nextPath);
      setDirectories(data.directories ?? []);
      setDrives(data.drives ?? null);
      return nextPath;
    } catch (cause) {
      setLoadError(errorMessage(cause));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  /** The path field's text as typed; an error about the last folder tried goes. */
  const editPath = useCallback((text: string) => {
    setPathInput(text);
    setLoadError(null);
  }, []);

  useEffect(() => {
    void navigateTo(initialPath || undefined);
  }, [initialPath, navigateTo]);

  return { currentPath, parentDirectory, pathInput, editPath, directories, drives, loadError, loading, navigateTo };
}
