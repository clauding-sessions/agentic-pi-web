// What Git reports changed in the project: the files with their status, the lines added and
// removed, and the folders holding changes (their rows are marked). Read again on each refresh.
import { useEffect, useMemo, useState } from "react";
import { readGitStatus } from "@/lib/api/git";
import { changedDirectories } from "@/lib/files/file-explorer";
import { normalizeFilePathSlashes } from "@/lib/files/file-paths";
import type { GitFileStatus } from "@/lib/files/git-types";

const NO_LINES = { additions: 0, deletions: 0 };

export function useGitChanges(cwd: string, refreshToken: string, onChangesCountChange?: (count: number) => void) {
  const [files, setFiles] = useState<GitFileStatus[]>([]);
  const [lineStats, setLineStats] = useState(NO_LINES);

  useEffect(() => {
    let cancelled = false;
    // Aborting a replaced request also stops its scan on the server (#1584).
    const controller = new AbortController();
    readGitStatus(cwd, controller.signal)
      .then((status) => {
        if (cancelled) return;
        setFiles(status.isGitRepository ? status.files : []);
        setLineStats(status.isGitRepository ? { additions: status.additions, deletions: status.deletions } : NO_LINES);
      })
      .catch(() => {
        if (cancelled) return;
        setFiles([]);
        setLineStats(NO_LINES);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [cwd, refreshToken]);

  useEffect(() => {
    onChangesCountChange?.(files.length);
  }, [files, onChangesCountChange]);

  const statusByPath = useMemo(() => new Map(files.map((status) => [normalizeFilePathSlashes(status.filePath), status])), [files]);
  const changedDirectoryPaths = useMemo(() => changedDirectories(cwd, files), [cwd, files]);
  return { files, lineStats, statusByPath, changedDirectoryPaths };
}

export type GitChanges = ReturnType<typeof useGitChanges>;
