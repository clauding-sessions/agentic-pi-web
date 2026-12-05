// A stable array of refs, one per message the chat measures (the minimap reads where each turn starts).

import { useRef, type RefObject } from "react";

export function useMessageRefs(count: number): RefObject<(HTMLDivElement | null)[]> {
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  refs.current = Array(count).fill(null).map((_, i) => refs.current[i] ?? null);
  return refs;
}
