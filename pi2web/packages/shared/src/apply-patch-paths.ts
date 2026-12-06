// From Pi Web's lib/apply-patch.ts and lib/turn-written-files.ts (MIT, Copyright (c) 2026 agegr).
// The files a Codex-style `apply_patch` call (the pi-apply-patch extension)
// names and writes, read from its input (a V4A patch document under `input`)
// and its result's `details` (`result.appliedFiles`, `result.failures`,
// `preview.files`). The chat's written-files list and an agent node's
// `writtenFiles` read the same rule (T9.1/2); rendering the patch stays in the
// web app.
import { isRecord } from "./is-record.ts";

const FILE_HEADER = /^\*\*\* (Add|Delete|Update) File: (.+)$/;
const MOVE_TO = /^\*\*\* Move to: (.+)$/;

/** The file paths a V4A patch document targets, in order, deduped. */
export function extractApplyPatchPaths(patchText: string): string[] {
  const paths: string[] = [];
  for (const match of patchText.matchAll(/^\*\*\* (?:Add|Delete|Update) File: (.+)$/gm)) {
    const filePath = (match[1] ?? "").trim();
    if (filePath && !paths.includes(filePath)) paths.push(filePath);
  }
  return paths;
}

/** The patch document of an apply_patch call's input; `rawInput` while it still streams. */
export function getApplyPatchInputText(input: unknown, rawInput?: string): string {
  if (isRecord(input) && typeof input.input === "string" && input.input.length > 0) return input.input;
  return typeof rawInput === "string" ? rawInput : "";
}

/** pi-apply-patch reports per-file failures on a normal result (`details.result.failures`), not as `isError`. */
export function applyPatchResultHasFailures(details: unknown): boolean {
  if (!isRecord(details) || !isRecord(details.result)) return false;
  const failures = details.result.failures;
  return Array.isArray(failures) && failures.length > 0;
}

/** The paths the extension says landed; null when it does not say, so callers fall back. */
export function getApplyPatchAppliedFiles(details: unknown): string[] | null {
  if (!isRecord(details) || !isRecord(details.result)) return null;
  const applied = details.result.appliedFiles;
  if (!Array.isArray(applied)) return null;
  return applied.filter((filePath): filePath is string => typeof filePath === "string" && filePath.length > 0);
}

interface PlannedFile {
  path: string;
  /** Where an update moves the file; it is written there. */
  movePath?: string;
  operation: "add" | "delete" | "update";
}

function previewFiles(details: unknown): PlannedFile[] {
  const files = isRecord(details) && isRecord(details.preview) ? details.preview.files : undefined;
  if (!Array.isArray(files)) return [];
  return files.flatMap((entry): PlannedFile[] => {
    if (!isRecord(entry) || typeof entry.filePath !== "string" || !entry.filePath) return [];
    const operation = entry.operation === "add" || entry.operation === "delete" ? entry.operation : "update";
    return [{ path: entry.filePath, operation, ...(typeof entry.movePath === "string" && entry.movePath ? { movePath: entry.movePath } : {}) }];
  });
}

function documentFiles(patchText: string): PlannedFile[] {
  const files: PlannedFile[] = [];
  for (const line of patchText.split(/\r?\n/)) {
    const header = FILE_HEADER.exec(line);
    const move = MOVE_TO.exec(line);
    const last = files.at(-1);
    if (header) files.push({ path: (header[2] ?? "").trim(), operation: (header[1]?.toLowerCase() ?? "update") as PlannedFile["operation"] });
    else if (move && last?.operation === "update") last.movePath = (move[1] ?? "").trim();
  }
  return files.filter((file) => file.path);
}

/** Paths written by a plan: deletes write nothing; a moved file is written at its new path. */
const writtenBy = (files: PlannedFile[]) => files.filter((file) => file.operation !== "delete").map((file) => file.movePath ?? file.path);

/**
 * The paths one finished apply_patch call wrote, as given (not resolved):
 * `appliedFiles` when the extension lists them (what landed, rename targets
 * included), else nothing after a reported failure, else the preview, else the
 * patch document. Deleted files are never among them.
 */
export function applyPatchWrittenPaths(input: unknown, details: unknown): string[] {
  const planned = [...previewFiles(details), ...documentFiles(getApplyPatchInputText(input))];
  const deleted = new Set(planned.filter((file) => file.operation === "delete").map((file) => file.path));
  const applied = getApplyPatchAppliedFiles(details);
  if (applied) return applied.filter((filePath) => !deleted.has(filePath));
  if (applyPatchResultHasFailures(details)) return [];
  const fromPreview = writtenBy(previewFiles(details));
  return fromPreview.length > 0 ? fromPreview : writtenBy(documentFiles(getApplyPatchInputText(input)));
}
