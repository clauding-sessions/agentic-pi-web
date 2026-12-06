// The explorer's file search: the bounded file index @ mentions use, asked as the query changes
// (debounced), its matches as a tree whose folders open, the user's own collapses kept as they type.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { searchFileIndex } from "@/lib/api/file-index";
import { matchDirectories, searchResultNodes, withPath, withPaths } from "@/lib/files/file-explorer";

const SEARCH_DEBOUNCE_MS = 150;

export function useFileSearch(cwd: string, open: boolean) {
  const [query, setQuery] = useState("");
  const [paths, setPaths] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setPaths([]);
      setLoading(false);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    const timer = setTimeout(() => {
      searchFileIndex(cwd, trimmed, controller.signal)
        .then((matches) => setPaths(matches.filter((entry) => !entry.isDir).map((entry) => entry.path)))
        .catch(() => {
          if (controller.signal.aborted) return;
          setPaths([]);
          setFailed(true);
        })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, SEARCH_DEBOUNCE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [cwd, open, query]);

  // The search field takes the focus whenever the search opens.
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Every folder holding a match opens; a folder the user closed stays closed until a new match.
  useEffect(() => {
    if (paths.length === 0) return;
    const directories = matchDirectories(cwd, paths);
    setExpanded((previous) => withPaths(previous, directories));
  }, [cwd, paths]);

  const roots = useMemo(() => searchResultNodes(cwd, paths), [cwd, paths]);
  const toggleExpanded = useCallback((path: string, isOpen: boolean) => setExpanded((previous) => withPath(previous, path, isOpen)), []);

  return { query, setQuery, hasQuery: query.trim().length > 0, paths, loading, failed, expanded, toggleExpanded, roots, inputRef };
}

export type FileSearch = ReturnType<typeof useFileSearch>;
