// The controls row's own state: the reasoning and tool menus, the phone's folded strip of
// controls, closing them on an outside click, and the guard against a click meant for Stop.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { isRunEndStrayClick } from "@/lib/chat-input/composer";

export type ComposerControls = ReturnType<typeof useComposerControls>;

export function useComposerControls(isStreaming: boolean, isMobile: boolean) {
  const [toolDropdownOpen, setToolDropdownOpen] = useState(false);
  const [thinkingDropdownOpen, setThinkingDropdownOpen] = useState(false);
  const [controlsMenuOpen, setControlsMenuOpen] = useState(false);
  const toolDropdownRef = useRef<HTMLDivElement>(null);
  const thinkingDropdownRef = useRef<HTMLDivElement>(null);
  const controlsMenuRef = useRef<HTMLDivElement>(null);

  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e: globalThis.MouseEvent) => {
      if (toolDropdownRef.current && !toolDropdownRef.current.contains(e.target as Node)) {
        setToolDropdownOpen(false);
      }
      if (thinkingDropdownRef.current && !thinkingDropdownRef.current.contains(e.target as Node)) {
        setThinkingDropdownOpen(false);
      }
      if (controlsMenuRef.current && !controlsMenuRef.current.contains(e.target as Node)) {
        setControlsMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  useEffect(() => {
    if (!isStreaming) return;
    setToolDropdownOpen(false);
  }, [isStreaming]);

  // Set in the commit that swaps Stop for Compact, before any click can reach it.
  const runEndedAtRef = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    if (!isStreaming) return;
    return () => { runEndedAtRef.current = performance.now(); };
  }, [isStreaming]);
  const isStrayClick = (e: MouseEvent) => isRunEndStrayClick(e.detail, performance.now() - runEndedAtRef.current);

  useEffect(() => {
    if (!isMobile) setControlsMenuOpen(false);
  }, [isMobile]);

  return {
    toolDropdownOpen,
    setToolDropdownOpen,
    toolDropdownRef,
    thinkingDropdownOpen,
    setThinkingDropdownOpen,
    thinkingDropdownRef,
    controlsMenuOpen,
    setControlsMenuOpen,
    controlsMenuRef,
    isStrayClick,
    /** The phone's strip folds back, its menus with it. */
    collapse() {
      setToolDropdownOpen(false);
      setThinkingDropdownOpen(false);
      setControlsMenuOpen(false);
    },
  };
}
