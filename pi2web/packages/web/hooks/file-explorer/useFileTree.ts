// The explorer's tree: the project folder's entries, which folders are open (kept per project for
// the page's life, so moving to another project and back does not fold the tree), the entries an
// upload just added, and the refresh every listing follows.
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/errors";
import { listDirectory } from "@/lib/api/files";
import { fileNodes, remapPaths, withPath, type FileNode } from "@/lib/files/file-explorer";
import { createExpandedPathsMemory } from "@/lib/files/file-tree-expansion";

const expandedPathsByCwd = createExpandedPathsMemory();

export function useFileTree(cwd: string, refreshKey: number | undefined, showHidden: boolean) {
  const [roots, setRoots] = useState<FileNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [highlightedPaths, setHighlightedPaths] = useState<Set<string>>(new Set());
  const [treeRefreshKey, setTreeRefreshKey] = useState(0);
  const prevCwdRef = useRef<string | null>(null);
  const expandedPathsRef = useRef(expandedPaths);
  /** Changes on every refresh: an open folder lists itself again, a closed one when it opens. */
  const refreshToken = `${refreshKey ?? 0}:${treeRefreshKey}`;

  const refresh = useCallback(() => setTreeRefreshKey((key) => key + 1), []);
  const toggleExpanded = useCallback((path: string, open: boolean) => setExpandedPaths((previous) => withPath(previous, path, open)), []);
  /** A moved or renamed folder stays open under its new path. */
  const remapExpanded = useCallback((from: string, to: string) => setExpandedPaths((previous) => remapPaths(previous, from, to)), []);
  /** The entries an upload added, marked until the next upload. */
  const highlight = useCallback((paths: string[]) => setHighlightedPaths(new Set(paths)), []);

  // Declared before the cwd effect, so that one saves the set the user last saw.
  useEffect(() => {
    expandedPathsRef.current = expandedPaths;
  }, [expandedPaths]);

  // An explorer that unmounts (its cwd gone, then back) saves its folder's set too, so it comes back open.
  useEffect(() => () => {
    if (prevCwdRef.current !== null) expandedPathsByCwd.save(prevCwdRef.current, expandedPathsRef.current);
  }, []);

  useEffect(() => {
    const previousCwd = prevCwdRef.current;
    const cwdChanged = previousCwd !== cwd;
    prevCwdRef.current = cwd;
    // The open folders change with the project, not on a refresh. The roots unmount while the new
    // project loads, so each restored folder mounts open and lists itself; one that is gone is
    // never listed to look.
    if (cwdChanged) {
      if (previousCwd !== null) expandedPathsByCwd.save(previousCwd, expandedPathsRef.current);
      const restored = expandedPathsByCwd.restore(cwd);
      expandedPathsRef.current = restored;
      setExpandedPaths(restored);
      setHighlightedPaths(new Set());
    }
    setLoading(cwdChanged);
    setError(null);
    let cancelled = false;
    listDirectory(cwd, showHidden)
      .then((entries) => { if (!cancelled) setRoots(fileNodes(cwd, entries)); })
      .catch((failure) => { if (!cancelled) setError(errorMessage(failure)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [cwd, refreshKey, treeRefreshKey, showHidden]);

  // Files changed outside Pi2Web (an editor, a terminal) show up once the window is back in front (#1144).
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  return { roots, loading, error, expandedPaths, toggleExpanded, remapExpanded, highlightedPaths, highlight, refresh, refreshToken };
}

export type FileTree = ReturnType<typeof useFileTree>;
