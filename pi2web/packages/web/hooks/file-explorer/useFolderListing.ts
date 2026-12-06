// One folder row's entries: listed when it opens (from anywhere: a click, a restored set, a drag
// hovering it, New folder), again on a refresh or when the hidden-entries switch changes (an open
// folder now, a closed one when it next opens). A link leading outside the project is not listed
// until the operator allows its target (#748).
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import { allowOutsideLink, listDirectory } from "@/lib/api/files";
import { errorMessage } from "@/lib/errors";
import { fileNodes, type FileNode } from "@/lib/files/file-explorer";

interface Options {
  open: boolean;
  showHidden: boolean;
  refreshToken: string | undefined;
}

export function useFolderListing(node: FileNode, { open, showHidden, refreshToken }: Options) {
  const { t } = useI18n();
  const [children, setChildren] = useState<FileNode[]>(node.children ?? []);
  const [loaded, setLoaded] = useState(node.loaded ?? false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [allowedLinkTarget, setAllowedLinkTarget] = useState<string | null>(null);
  const [allowingLink, setAllowingLink] = useState(false);
  const [allowLinkError, setAllowLinkError] = useState<string | null>(null);
  /** The link's target while it waits to be allowed. */
  const pendingLinkTarget = node.outsideLinkTarget && node.outsideLinkTarget !== allowedLinkTarget ? node.outsideLinkTarget : null;

  // A listing that reports the link again (a server restart forgets allowed targets, or the link
  // was pointed elsewhere) needs a new decision.
  useEffect(() => {
    setAllowedLinkTarget(null);
    setAllowLinkError(null);
  }, [node.outsideLinkTarget]);

  const loadChildren = useCallback(async (force = false) => {
    if (loaded && !force) return;
    setLoading(true);
    setLoadError(null);
    try {
      setChildren(fileNodes(node.fullPath, await listDirectory(node.fullPath, showHidden)));
      setLoaded(true);
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [loaded, node.fullPath, showHidden]);

  // These run on their trigger alone: the listing state they read is current then, and a change
  // of it must not list again.
  const listedShowHiddenRef = useRef(showHidden);
  useEffect(() => {
    if (listedShowHiddenRef.current === showHidden) return;
    listedShowHiddenRef.current = showHidden;
    if (!loaded) return;
    if (open && !pendingLinkTarget) void loadChildren(true);
    else setLoaded(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHidden]);

  useEffect(() => {
    if (node.isDir && open && !loaded && !loading && !pendingLinkTarget) void loadChildren();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (refreshToken === undefined || !loaded || pendingLinkTarget) return;
    if (open) void loadChildren(true);
    else setLoaded(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const allowLink = useCallback(async (event: MouseEvent) => {
    event.stopPropagation();
    if (!pendingLinkTarget) return;
    // A link to `/`, `~` or a parent of the project opens far more than a sibling folder, and a
    // cloned repository can contain one.
    if (node.outsideLinkEncloses && !window.confirm(t("files.allowEnclosingLinkConfirm", { target: pendingLinkTarget }))) return;
    setAllowingLink(true);
    setAllowLinkError(null);
    try {
      await allowOutsideLink(node.fullPath, pendingLinkTarget);
      setAllowedLinkTarget(pendingLinkTarget);
      await loadChildren(true);
    } catch (error) {
      setAllowLinkError(errorMessage(error));
    } finally {
      setAllowingLink(false);
    }
  }, [node.fullPath, node.outsideLinkEncloses, pendingLinkTarget, loadChildren, t]);

  return { children, loaded, loading, loadError, loadChildren, pendingLinkTarget, allowLink, allowingLink, allowLinkError };
}
