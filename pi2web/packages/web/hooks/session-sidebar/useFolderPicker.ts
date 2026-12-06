// The folder picker (components/DirectoryPicker.tsx): a folder typed or
// browsed to, or today's default one, validated by the server before the
// sidebar's cwd moves there, or before the composer's bar decides to.
import { useCallback, useRef, useState } from "react";
import { createDefaultCwd, validateCwd } from "@/lib/api/folders";
import { errorMessage } from "@/lib/errors";
import type { NewSessionTarget } from "@/lib/sessions/new-session-context";
import type { ValidatedProject } from "@/lib/session-sidebar/types";
import { loadLastCustomCwd, saveLastCustomCwd } from "@/lib/session-sidebar/sidebar-storage";
import type { FocusAfterCommit } from "./useFocusAfterCommit";

/** Who opened the picker: the files tab's project list, or the composer's bar. */
type PickerPurpose = "files" | "new-session";

interface Options {
  setSelectedCwd: (cwd: string) => void;
  setValidatedProject: (project: ValidatedProject) => void;
  focusAfterCommit: FocusAfterCommit;
}

export function useFolderPicker({ setSelectedCwd, setValidatedProject, focusAfterCommit }: Options) {
  // Open for the files tab's project list, or for the composer's bar ("new-session").
  const [customPathOpen, setCustomPathOpen] = useState<false | PickerPurpose>(false);
  const [customPathValue, setCustomPathValue] = useState(loadLastCustomCwd);
  const [customPathError, setCustomPathError] = useState<string | null>(null);
  const [customPathValidating, setCustomPathValidating] = useState(false);
  // The composer's "Open another project…": where the validated folder goes,
  // and the control focus returns to when the composer does not move.
  const folderPickRef = useRef<((target: NewSessionTarget) => void) | null>(null);
  const folderReturnFocusRef = useRef<HTMLElement | null>(null);

  // `purpose`: who asked, the folder picker's opener by default ("Use default directory" names its own).
  const commitCustomPath = useCallback(async (candidate?: string, { remember = true, purpose = customPathOpen } = {}) => {
    const path = (candidate ?? customPathValue).trim();
    if (!path || customPathValidating) return;

    setCustomPathValidating(true);
    setCustomPathError(null);
    try {
      const { ok, status, data } = await validateCwd(path);
      if (!ok || data.error || !data.cwd || !data.projectRoot || !data.projectKey) {
        setCustomPathError(data.error ?? `HTTP ${status}`);
        return;
      }
      if (remember) {
        saveLastCustomCwd(data.cwd);
        setCustomPathValue(data.cwd);
      }
      setCustomPathOpen(false);
      if (purpose === "new-session") {
        // The composer's bar asked: the shell decides whether its fresh
        // composer moves there, and the sidebar's cwd moves only with it.
        const pick = folderPickRef.current;
        const opener = folderReturnFocusRef.current;
        folderPickRef.current = null;
        folderReturnFocusRef.current = null;
        pick?.({ cwd: data.cwd, projectKey: data.projectKey, projectRoot: data.projectRoot });
        // Not moved (the folder in use): the bar's control takes focus back.
        focusAfterCommit(() => (opener?.isConnected ? opener : null));
        return;
      }
      setValidatedProject({
        cwd: data.cwd,
        root: data.projectRoot,
        key: data.projectKey,
      });
      setSelectedCwd(data.cwd);
    } catch (e) {
      setCustomPathError(errorMessage(e));
    } finally {
      setCustomPathValidating(false);
    }
  }, [customPathOpen, customPathValue, customPathValidating, focusAfterCommit, setSelectedCwd, setValidatedProject]);

  const handleCustomPathClick = useCallback(() => {
    setCustomPathOpen("files");
    setCustomPathError(null);
  }, []);
  const handleDefaultCwd = useCallback(async (purpose: PickerPurpose = "files") => {
    try {
      const data = await createDefaultCwd();
      // Select it like any other directory, so validation, project identity and
      // the file allow-list all go through /api/cwd/validate. It is not a path
      // the user typed, so the custom-path picker does not remember it.
      if (data.cwd) await commitCustomPath(data.cwd, { remember: false, purpose });
    } catch {
      // ignore
    }
  }, [commitCustomPath]);
  // The composer's bar asks through the handle, which is made once.
  const handleDefaultCwdRef = useRef(handleDefaultCwd);
  handleDefaultCwdRef.current = handleDefaultCwd;

  const openFolderForNewSession = useCallback((onPicked: (target: NewSessionTarget) => void, returnFocusTo: HTMLElement | null) => {
    folderPickRef.current = onPicked;
    folderReturnFocusRef.current = returnFocusTo;
    setCustomPathError(null);
    setCustomPathOpen("new-session");
  }, []);
  const openDefaultDirectoryForNewSession = useCallback((onPicked: (target: NewSessionTarget) => void) => {
    folderPickRef.current = onPicked;
    folderReturnFocusRef.current = null;
    void handleDefaultCwdRef.current("new-session");
  }, []);

  const cancel = () => {
    // The composer's "Open another project…" puts focus back on its
    // control: the picker took it and leaves nothing behind.
    const opener = customPathOpen === "new-session" ? folderReturnFocusRef.current : null;
    folderPickRef.current = null;
    folderReturnFocusRef.current = null;
    setCustomPathOpen(false);
    setCustomPathError(null);
    if (opener) focusAfterCommit(() => (opener.isConnected ? opener : null));
  };

  return {
    open: customPathOpen,
    value: customPathValue,
    error: customPathError,
    validating: customPathValidating,
    commitCustomPath,
    cancel,
    handleCustomPathClick,
    handleDefaultCwd,
    openFolderForNewSession,
    openDefaultDirectoryForNewSession,
  };
}

export type FolderPicker = ReturnType<typeof useFolderPicker>;
