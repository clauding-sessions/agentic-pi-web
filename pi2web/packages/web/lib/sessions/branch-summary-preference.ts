// Whether a branch switch asks pi to summarize the branch left behind (pi's /tree
// "Summarize", T7.2/1). Off by default: a summary is a model call.
const STORAGE_KEY = "pi2web-summarize-left-branch";

export function summarizeLeftBranch(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setSummarizeLeftBranch(summarize: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(summarize));
  } catch {
    // not saved: the switch keeps its old state next time
  }
}
