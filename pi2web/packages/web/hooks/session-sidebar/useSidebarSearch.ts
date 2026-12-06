import { useState } from "react";

/** The sidebar's two searches: the sessions' (its field and query) and the files' (FileExplorer's field). */
export function useSidebarSearch() {
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [sessionSearchQuery, setSessionSearchQuery] = useState("");
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  return { sessionSearchOpen, setSessionSearchOpen, sessionSearchQuery, setSessionSearchQuery, fileSearchOpen, setFileSearchOpen };
}

export type SidebarSearch = ReturnType<typeof useSidebarSearch>;
