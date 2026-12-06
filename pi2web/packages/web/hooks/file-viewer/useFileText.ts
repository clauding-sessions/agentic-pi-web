// A text file's content for the viewer, read in chunks (Load more) and kept live through a file watch: a change, or a
// reconnect that finds the file changed, reads it again and asks for the diff again through `refreshDiff`.

import { useCallback, useEffect, useRef, useState } from "react";
import { fileVersion, fileVersionChanged } from "@/lib/files/file-version";
import { trackEventSource } from "@/lib/debug/page-debug";
import { type FileText, readFileMeta, readFileText, watchFile } from "@/lib/api/files";
import { useWatchRecovery } from "./useWatchRecovery";

export function useFileText(
  filePath: string,
  sourceSessionId: string | null | undefined,
  watchEnabled: boolean,
  refreshDiff: (filePath: string) => Promise<void>,
) {
  const [data, setData] = useState<FileText | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const [watchAttempt, superviseWatch] = useWatchRecovery();
  const esRef = useRef<EventSource | null>(null);
  const contentRequestRef = useRef(0);
  // The version of the content on screen; a reconnect that finds it unchanged
  // keeps what is loaded (Load more chunks, scroll, highlighting).
  const shownVersionRef = useRef<string | null>(null);

  const fetchContent = useCallback((filePath: string, offset = 0) => {
    const requestId = ++contentRequestRef.current;
    return readFileText(filePath, sourceSessionId, offset)
      .then((d) => {
        if (requestId !== contentRequestRef.current) return null;
        if (d.error) {
          setError(d.error);
          return null;
        }
        shownVersionRef.current = fileVersion(d);
        setError(null);
        setData((current) => offset && current
          ? { ...d, content: current.content + d.content }
          : d);
        return d;
      })
      .catch((e) => {
        if (requestId !== contentRequestRef.current) return null;
        setError(String(e));
        return null;
      });
  }, [sourceSessionId]);

  /** Reads the next chunk after `offset` onto the content on screen. */
  const loadMore = useCallback((offset: number) => {
    setLoadingMore(true);
    void fetchContent(filePath, offset).finally(() => setLoadingMore(false));
  }, [fetchContent, filePath]);

  // Reset and load the file itself when its identity changes. Live watching is
  // managed separately so pausing it never clears the displayed content.
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setData(null);
    setWatching(false);
    shownVersionRef.current = null;

    fetchContent(filePath).finally(() => {
      if (active) setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [filePath, fetchContent, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      void fetchContent(filePath);
      void refreshDiff(filePath);
    };

    const es = trackEventSource("file-watch", watchFile(filePath, sourceSessionId), filePath);
    esRef.current = es;
    const stopSupervising = superviseWatch(es);

    es.addEventListener("connected", () => {
      setWatching(true);
      // The server emits connected only after its watcher exists. Reading now
      // closes the gap between the last snapshot and live events, unless the
      // file on screen is still the one on disk (a reconnect). The diff is read
      // again either way: a commit made meanwhile changes it, not the file.
      const shown = shownVersionRef.current;
      if (shown === null) {
        synchronize();
        return;
      }
      readFileMeta(filePath, sourceSessionId)
        .then((meta) => {
          if (!active) return;
          if (fileVersionChanged(shownVersionRef.current, fileVersion(meta))) synchronize();
          else void refreshDiff(filePath);
        })
        .catch(() => {
          if (active) synchronize();
        });
    });

    es.addEventListener("change", synchronize);

    const markDisconnected = () => {
      setWatching(false);
    };
    es.addEventListener("error", markDisconnected);
    es.onerror = markDisconnected;

    return () => {
      active = false;
      es.close();
      stopSupervising();
      if (esRef.current === es) esRef.current = null;
    };
  }, [filePath, fetchContent, refreshDiff, sourceSessionId, watchEnabled, watchAttempt, superviseWatch]);

  return { data, loading, loadingMore, error, watching, loadMore };
}
