import { createContext, useContext } from "react";

/** Opens a session inside this page, as picking its sidebar row does; false
 *  when the page cannot (the session is not listed), so the link it came from
 *  is left to the browser. AppShell provides it. */
export const OpenSessionContext = createContext<((sessionId: string) => boolean) | null>(null);

/** The page's session opener, for a link in the transcript (a quoted session's title): a plain
 *  click must not reload the whole app. Null outside AppShell. */
export function useOpenSession(): ((sessionId: string) => boolean) | null {
  return useContext(OpenSessionContext);
}
