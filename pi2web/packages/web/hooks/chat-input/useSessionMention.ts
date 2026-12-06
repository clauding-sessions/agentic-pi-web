// The composer's quoted sessions: the # menu (like @ for files, but its completion adds a chip
// whose transcript the server quotes at send time, lib/session-reference.ts) and the chips added
// from outside, the sidebar's "Insert into chat" or a dragged row.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ComposerDraft } from "@/hooks/chat-input/useComposerDraft";
import { listSessions } from "@/lib/api/sessions";
import { autoGrowTextarea } from "@/lib/chat-input/textarea";
import { extractHashQuery, filterSessionEntries, HASH_RESULT_LIMIT, type HashQueryMatch } from "@/lib/chat-input/session-fuzzy";
import { canAddSessionReference, type SessionReferenceTarget } from "@/lib/chat-input/session-reference-target";
import type { SessionInfo } from "@/lib/types";
import { subscribeUpwardMenuMaxHeight } from "@/lib/chat-input/upward-menu";

interface Options {
  draft: ComposerDraft;
  cwd: string | null | undefined;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  extensionUiOpen: boolean;
}

export type SessionMention = ReturnType<typeof useSessionMention>;

export function useSessionMention({ draft, cwd, textareaRef, extensionUiOpen }: Options) {
  const { value, setValue, valueRef, attachedReferencesRef, setAttachedReferences } = draft;
  const [hashQuery, setHashQuery] = useState<HashQueryMatch | null>(null);
  const [hashMenuOpen, setHashMenuOpen] = useState(false);
  const [hashMenuMaxHeight, setHashMenuMaxHeight] = useState<number | null>(null);
  const [hashActiveIndex, setHashActiveIndex] = useState(0);
  const [hashSessions, setHashSessions] = useState<SessionInfo[] | null>(null);
  const [hashLoading, setHashLoading] = useState(false);
  const hashMenuRef = useRef<HTMLDivElement>(null);
  const hashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hashFetchingRef = useRef(false);

  // A referenced session joins the composer as a chip: its text never enters the
  // textarea, so the draft stays the user's own words and the token is built
  // when the message is sent (lib/chat-input/session-reference-target.ts).
  const addSessionReference = useCallback((reference: SessionReferenceTarget) => {
    const current = attachedReferencesRef.current;
    const next = canAddSessionReference(current, reference.id) ? [...current, reference] : current;
    if (next !== current) {
      attachedReferencesRef.current = next;
      setAttachedReferences(next);
    }
    setHashQuery(null);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      autoGrowTextarea(ta);
    });
  }, [attachedReferencesRef, setAttachedReferences, textareaRef]);

  const updateHashQuery = useCallback((text: string, cursor: number | null) => {
    const pos = cursor ?? text.length;
    setHashQuery(extractHashQuery(text.slice(0, pos)));
  }, []);

  // The composer's project root (from the catalogue) ranks that project's
  // sessions first, as OpenCode ranks its @ session search.
  const currentProjectRoot = useMemo(() => {
    if (!cwd || !hashSessions) return undefined;
    return hashSessions.find((s) => s.cwd === cwd)?.projectRoot ?? undefined;
  }, [cwd, hashSessions]);

  const hashMatches: SessionInfo[] = useMemo(() => (
    hashQuery !== null && hashSessions
      ? filterSessionEntries(hashSessions, hashQuery.query, HASH_RESULT_LIMIT, currentProjectRoot)
      : []
  ), [hashQuery, hashSessions, currentProjectRoot]);

  // A query of several words that matches nothing is prose after a `#tag`, not
  // a search: the menu closes rather than stay up (taking the arrow keys) for
  // the rest of the line.
  const hashGaveUp = hashQuery !== null && hashSessions !== null && hashMatches.length === 0 && /\s/.test(hashQuery.query);
  const hashTokenKey = hashQuery === null || hashGaveUp ? null : `${hashQuery.start}:${hashQuery.query}`;
  useEffect(() => {
    if (hashTokenKey === null) {
      setHashMenuOpen(false);
      setHashActiveIndex(0);
      return;
    }
    setHashMenuOpen(true);
    setHashActiveIndex(0);
  }, [hashTokenKey]);

  // Fetch the session catalogue when the menu opens, once per component
  // instance; the server caches its own scan.
  useEffect(() => {
    if (!hashMenuOpen || hashSessions !== null || hashFetchingRef.current) return;
    hashFetchingRef.current = true;
    setHashLoading(true);
    listSessions()
      .then((data) => setHashSessions(data.sessions ?? []))
      .catch(() => {
        // Leave the menu empty; the next open retries.
      })
      .finally(() => {
        hashFetchingRef.current = false;
        setHashLoading(false);
      });
  }, [hashMenuOpen, hashSessions]);

  const applyHashCompletion = useCallback((session: SessionInfo) => {
    if (!hashQuery) return;
    const ta = textareaRef.current;
    const caret = ta?.selectionStart ?? value.length;
    // The query leaves the draft by state, not by typing it out: the chip takes
    // its place, and a native edit here raced the controlled value (the text
    // came back on the next render).
    const next = `${value.slice(0, hashQuery.start)}${value.slice(caret)}`;
    valueRef.current = next;
    setValue(next);
    if (ta) {
      ta.value = next;
      ta.setSelectionRange(hashQuery.start, hashQuery.start);
    }
    setHashMenuOpen(false);
    setHashActiveIndex(0);
    addSessionReference({
      id: session.id,
      title: session.name || session.firstMessage || session.id,
      cwd: session.cwd,
      modified: session.modified,
    });
  }, [hashQuery, addSessionReference, value, valueRef, setValue, textareaRef]);

  useEffect(() => {
    if (hashActiveIndex >= hashMatches.length) {
      setHashActiveIndex(Math.max(0, hashMatches.length - 1));
    }
  }, [hashMatches.length, hashActiveIndex]);

  useEffect(() => {
    hashItemRefs.current.length = hashMatches.length;
  }, [hashMatches.length]);

  useEffect(() => {
    if (!hashMenuOpen || extensionUiOpen) return;
    hashItemRefs.current[hashActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [hashActiveIndex, hashMenuOpen, extensionUiOpen]);

  useLayoutEffect(() => {
    if (!hashMenuOpen || hashQuery === null || extensionUiOpen) {
      setHashMenuMaxHeight(null);
      return;
    }
    const menu = hashMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (nextHeight) => {
      setHashMenuMaxHeight((current) => current === nextHeight ? current : nextHeight);
    });
  }, [hashMenuOpen, hashQuery, extensionUiOpen]);

  return {
    query: hashQuery,
    setQuery: setHashQuery,
    update: updateHashQuery,
    open: hashMenuOpen,
    setOpen: setHashMenuOpen,
    activeIndex: hashActiveIndex,
    setActiveIndex: setHashActiveIndex,
    matches: hashMatches,
    menuRef: hashMenuRef,
    itemRefs: hashItemRefs,
    maxHeight: hashMenuMaxHeight,
    /** The session catalogue is still being read. */
    loading: hashLoading && hashSessions === null,
    apply: applyHashCompletion,
    addSessionReference,
  };
}
