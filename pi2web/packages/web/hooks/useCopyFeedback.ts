import { useCallback, useEffect, useRef, useState } from "react";
import { copyText } from "@/lib/browser/clipboard";

const COPIED_MS = 1500;

/**
 * Copies text and says "Copied" for a moment. A refused copy is silent: no "Copied", and the
 * rejection is handled so it never surfaces as an unhandled one (lib/browser/clipboard.ts).
 */
export function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = useCallback((text: string) => {
    copyText(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    }, () => {});
  }, []);

  return { copied, copy };
}
