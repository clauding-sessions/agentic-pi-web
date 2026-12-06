import { useEffect } from "react";

// Keeps the document's title, even against a <title> something else writes into the head.
export function useWindowTitle(windowTitle: string) {
  useEffect(() => {
    const syncWindowTitle = () => {
      if (document.title !== windowTitle) document.title = windowTitle;
    };

    syncWindowTitle();
    const observer = new MutationObserver(syncWindowTitle);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [windowTitle]);
}
