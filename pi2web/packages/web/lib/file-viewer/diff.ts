// The file viewer's diff as data: a patch's lines for the one-column view, its rows for the two-column view, and
// the unchanged stretches folded around each change.

import {
  parseUnifiedPatch,
  type SplitDiffGap,
  type SplitDiffRow,
  type UnifiedDiffLine,
  unifiedDiffLines,
} from "@/lib/tools/patch";

// The same rows the tool card's split diff parses, in one column; see `unifiedDiffLines()`.
export type DiffLine = UnifiedDiffLine;

// Unchanged lines the patch leaves out between two hunks.
type DiffGap = SplitDiffGap;

export function diffLines(patch: string): Array<DiffLine | DiffGap> {
  const files = parseUnifiedPatch(patch);
  if (!files) return [];
  return files.flatMap(unifiedDiffLines);
}

// A row of the two-column diff: the old line beside the new one. Hunk headers
// carry no file content and are dropped, as in the one-column view.
export type DiffRow = Extract<SplitDiffRow, { type: "line" }>;

export function diffRows(patch: string): Array<DiffRow | DiffGap> {
  const files = parseUnifiedPatch(patch);
  if (!files) return [];
  return files.flatMap((file) => file.rows.filter((row): row is DiffRow | DiffGap => row.type !== "hunk"));
}

type DiffSegment<T> = { hidden: true; count: number | null } | { hidden: false; items: T[] };

// Show DIFF_CONTEXT lines around each change and fold the rest. Folded lines
// and the lines the patch leaves out between hunks share one marker; its count
// is unknown when a gap's is.
const DIFF_CONTEXT = 3;

export function collapseDiff<T extends { type: string }>(
  diff: Array<T | DiffGap>,
  isChange: (item: T) => boolean,
): { segments: DiffSegment<T>[]; shown: number } {
  const isGap = (item: T | DiffGap): item is DiffGap => item.type === "gap";
  const visible = new Set<number>();
  diff.forEach((item, index) => {
    if (isGap(item) || !isChange(item)) return;
    for (let j = Math.max(0, index - DIFF_CONTEXT); j <= Math.min(diff.length - 1, index + DIFF_CONTEXT); j++) {
      visible.add(j);
    }
  });
  const isShown = (j: number) => !isGap(diff[j]) && visible.has(j);
  const segments: DiffSegment<T>[] = [];
  let shown = 0;
  let i = 0;
  while (i < diff.length) {
    if (isShown(i)) {
      const items: T[] = [];
      while (i < diff.length && isShown(i)) {
        const item = diff[i];
        if (!isGap(item)) items.push(item);
        i++;
      }
      shown += items.length;
      segments.push({ hidden: false, items });
    } else {
      let count: number | null = 0;
      while (i < diff.length && !isShown(i)) {
        const item = diff[i];
        const skipped = isGap(item) ? item.count : 1;
        count = count === null || skipped === null ? null : count + skipped;
        i++;
      }
      segments.push({ hidden: true, count });
    }
  }
  return { segments, shown };
}
