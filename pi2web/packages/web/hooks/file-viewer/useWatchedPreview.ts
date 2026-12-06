// The file watch of an image, audio, video or document preview: the file's size, a load error, whether the watch is
// live, and `bust`, which moves on each new version of the file so the preview loads it again. A reconnect that finds
// the version on screen unchanged loads nothing.

import { useEffect, useRef, useState } from "react";
import { fileVersion, fileVersionChanged } from "@/lib/files/file-version";
import { trackEventSource } from "@/lib/debug/page-debug";
import { readFileMeta, watchFile } from "@/lib/api/files";
import { useWatchRecovery } from "./useWatchRecovery";

export interface WatchedPreviewOptions {
  /** Forgets what the viewer measured on the version shown (an image's pixel size, a duration). */
  clearShown?: () => void;
  /** Why a file of this size cannot be shown, or null when it can. */
  sizeError?: (size: number) => string | null;
  /** Reads the file's size on opening too, before any watch reports it. */
  readOnOpen?: boolean;
}

export function useWatchedPreview(
  filePath: string,
  sourceSessionId: string | null | undefined,
  watchEnabled: boolean,
  options: WatchedPreviewOptions = {},
) {
  const [watching, setWatching] = useState(false);
  const [watchAttempt, superviseWatch] = useWatchRecovery();
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);
  // The latest options, read by the effects without restarting the watch.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    setBust(0);
    setSize(null);
    optionsRef.current.clearShown?.();
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;
    if (!optionsRef.current.readOnOpen) return;

    let active = true;
    const requestId = ++syncRequestRef.current;
    readFileMeta(filePath, sourceSessionId)
      .then((d) => {
        if (!active || requestId !== syncRequestRef.current) return;
        if (d.error) setError(d.error);
        if (typeof d.size === "number") {
          setSize(d.size);
          const tooLarge = optionsRef.current.sizeError?.(d.size);
          if (tooLarge) setError(tooLarge);
        }
      })
      .catch((nextError) => {
        if (active && requestId === syncRequestRef.current) setError(String(nextError));
      });

    return () => {
      active = false;
    };
  }, [filePath, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      readFileMeta(filePath, sourceSessionId)
        .then((next) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (next.error) {
            setError(next.error);
            return;
          }
          if (typeof next.size === "number") {
            setSize(next.size);
            const tooLarge = optionsRef.current.sizeError?.(next.size);
            if (tooLarge) {
              setError(tooLarge);
              return;
            }
          }
          setError(null);
          const version = fileVersion(next);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          optionsRef.current.clearShown?.();
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const es = trackEventSource("file-watch", watchFile(filePath, sourceSessionId), filePath);
    esRef.current = es;
    const stopSupervising = superviseWatch(es);

    es.addEventListener("connected", () => {
      setWatching(true);
      synchronize();
    });
    es.addEventListener("change", (e) => {
      syncRequestRef.current += 1;
      shownVersionRef.current = null;
      try {
        const d = JSON.parse((e as MessageEvent).data) as { size?: number; mtime?: string };
        shownVersionRef.current = fileVersion(d);
        if (typeof d.size === "number") {
          setSize(d.size);
          const tooLarge = optionsRef.current.sizeError?.(d.size);
          if (tooLarge) {
            setError(tooLarge);
            return;
          }
        }
      } catch { /* ignore */ }
      optionsRef.current.clearShown?.();
      setError(null);
      setBust((b) => b + 1);
    });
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
  }, [filePath, sourceSessionId, watchEnabled, watchAttempt, superviseWatch]);

  return { watching, bust, size, error, setError };
}
