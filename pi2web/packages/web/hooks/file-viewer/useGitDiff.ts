// The file's diff against HEAD for the viewer's Diff mode: read on open, on the page's git refresh and whenever the
// watch reports a change. The newest request wins; `gitDiffResolved` says the first read for this file is in.

import { useCallback, useEffect, useRef, useState } from "react";
import type { GitFileDiffResponse } from "@/lib/files/git-types";
import { readGitDiff } from "@/lib/api/git";

export function useGitDiff(cwd: string | undefined, filePath: string, sourceSessionId: string | null | undefined, gitRefreshKey: number | undefined) {
  const [gitDiff, setGitDiff] = useState<GitFileDiffResponse | null>(null);
  const [gitDiffLoading, setGitDiffLoading] = useState(false);
  const [gitDiffResolved, setGitDiffResolved] = useState(false);
  const gitDiffRequestRef = useRef(0);

  const fetchGitDiff = useCallback(async (targetPath: string) => {
    const requestId = ++gitDiffRequestRef.current;
    setGitDiffLoading(true);
    if (!cwd) {
      setGitDiff(null);
      setGitDiffLoading(false);
      setGitDiffResolved(true);
      return;
    }

    try {
      const next = await readGitDiff(cwd, targetPath);
      if (requestId !== gitDiffRequestRef.current) return;
      setGitDiff(next);
    } catch {
      if (requestId === gitDiffRequestRef.current) setGitDiff(null);
    } finally {
      if (requestId === gitDiffRequestRef.current) {
        setGitDiffLoading(false);
        setGitDiffResolved(true);
      }
    }
  }, [cwd]);

  // Another file starts without a diff, unresolved, so a restored Diff mode waits for its read.
  useEffect(() => {
    setGitDiff(null);
    setGitDiffResolved(false);
  }, [filePath, sourceSessionId]);

  useEffect(() => {
    void fetchGitDiff(filePath);
  }, [fetchGitDiff, filePath, gitRefreshKey]);

  return { gitDiff, gitDiffLoading, gitDiffResolved, fetchGitDiff };
}
