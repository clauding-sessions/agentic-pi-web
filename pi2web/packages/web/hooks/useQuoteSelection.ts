import { createStoredChoice } from "./useStoredChoice";

// Settings › General: whether selecting text in a reply offers to quote it.
const quoteSelection = createStoredChoice<"true" | "false">(
  "pi-quote-selection-enabled",
  (raw) => (raw === "true" ? "true" : "false"),
  "false",
);

export function setQuoteSelectionEnabled(enabled: boolean): void {
  quoteSelection.set(enabled ? "true" : "false");
}

export function useQuoteSelectionEnabled(): boolean {
  return quoteSelection.use() === "true";
}
