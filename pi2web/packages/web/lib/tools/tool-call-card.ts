// A tool card's model: what a call and its result show — the header's label, the input as rows,
// a script, a written file or a patch, the result's text, images and diff. Nothing here touches
// React; hooks/message-view/useToolCallCard keeps the card's state and
// components/message-view/ToolCallBlock draws it.
import { isRecord } from "@pi2web/shared/is-record";
import { applyPatchPreviewToFiles, parseApplyPatchInput } from "@/lib/tools/apply-patch";
import { applyPatchResultHasFailures, extractApplyPatchPaths, getApplyPatchInputText } from "@pi2web/shared/apply-patch-paths";
import { CODEMODE_TOOL_NAME, codemodeCalls, codemodeScript, codemodeScriptPreview, stripCodemodeHeader, type CodemodeCalls } from "@/lib/tools/codemode-view";
import { mcpToolLabel, prettyMcpResultText, type McpToolLabel } from "@/lib/tools/mcp-tool-display";
import { getMessageImages } from "@/lib/transcript/message-view";
import { parseUnifiedPatch, type SplitDiffFile } from "@/lib/tools/patch";
import { toolCardSession } from "@/lib/agents/subagent-extension";
import { toolInputPreview } from "@/lib/tools/tool-fields";
import { isApplyPatchToolName, isEditToolName, isWriteToolName } from "@pi2web/shared/tool-names";
import type { ImageContent, ToolCallContent, ToolResultMessage } from "@/lib/types";

/** A result's unified patch, from `details.patch` or `details.diff`. */
export interface ResultDiff {
  text: string;
}

/** A codemode card: the script and the calls it made. */
export type CodemodeView = { code: string } & CodemodeCalls;

/** Everything a tool card shows that follows from its call and result alone. */
export interface ToolCallCard {
  /** The input is still streaming: incomplete JSON, labelled as being generated. */
  streamingInput: boolean;
  isEditTool: boolean;
  /** A write's file text in place of its JSON. */
  writtenFileText: string | null;
  /** The input as text: a write's file, the streamed JSON, or the arguments' JSON. */
  inputText: string;
  /** An apply_patch call's files, from its patch or its result's preview. */
  patchFiles: SplitDiffFile[] | null;
  /** The files an apply_patch call names, as its header's label. */
  patchLabel: string | null;
  codemode: CodemodeView | null;
  /** A running script's progress snapshot: calls, but no content yet. */
  codemodeRunning: boolean;
  /** How many calls a script made, counting those left out of its details. */
  codemodeCallCount: number;
  /** `server/tool` instead of the registered `mcp__server__tool`, as pi's TUI shows it. */
  mcpLabel: McpToolLabel | null;
  resultDiff: ResultDiff | null;
  resultText: string | null;
  resultImages: ImageContent[];
  /** The result says nothing: no text, or pi's "(no output)". */
  resultIsEmpty: boolean;
  isError: boolean;
  /** The session a subagent card opens. */
  subagent: { sessionId: string; label: string } | null;
  /** The model that saw a placeholder in place of a read image. */
  imageUnsupportedBy: string | null;
}

export function toolCallCard(block: ToolCallContent, result: ToolResultMessage | undefined): ToolCallCard {
  const writtenFileText = getWrittenFileText(block);
  const streamingInput = block.rawInput !== undefined;
  // A script and the calls it made, instead of the input JSON. Streamed input is
  // still incomplete JSON and keeps the generic view.
  const code = block.toolName === CODEMODE_TOOL_NAME && !streamingInput ? codemodeScript(block.input) : null;
  const codemode = code === null ? null : { code, ...codemodeCalls(result?.details) };
  const mcpLabel = mcpToolLabel(block.toolName, result?.details);

  const resultContent = result ? (codemode ? stripCodemodeHeader(result.content) : result.content) : [];
  const joinedResultText = result
    ? resultContent.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join("\n")
    : null;
  const resultText = mcpLabel && joinedResultText !== null ? prettyMcpResultText(joinedResultText) : joinedResultText;

  return {
    streamingInput,
    isEditTool: isEditToolName(block.toolName),
    writtenFileText,
    inputText: writtenFileText ?? getToolCallInputText(block),
    patchFiles: getApplyPatchFiles(block, result),
    patchLabel: isApplyPatchToolName(block.toolName) ? summarizeApplyPatchInput(block) : null,
    codemode,
    codemodeRunning: codemode !== null && result !== undefined && result.content.length === 0,
    codemodeCallCount: codemode ? codemode.calls.length + codemode.omitted : 0,
    mcpLabel,
    resultDiff: result && !result.isError ? getResultDiff(result) : null,
    resultText,
    resultImages: getMessageImages(resultContent),
    resultIsEmpty: resultText === null ? false : (resultText.trim() === "(no output)" || resultText.trim() === ""),
    isError: (result?.isError ?? false)
      || (isApplyPatchToolName(block.toolName) && applyPatchResultHasFailures(result?.details)),
    subagent: toolCardSession(result?.details),
    imageUnsupportedBy: readImageUnsupportedModel(block.toolName, result?.details),
  };
}

/**
 * The header's summary of the input: the files a patch names, a script's first line, or the
 * argument that says most. A call that names no file (an anchor-addressed edit) is labelled with
 * `resultPatchPath`, the one file its result's patch changed, the path its TUI renderer shows.
 */
export function toolCallPreview(block: ToolCallContent, card: ToolCallCard, resultPatchPath: string | null): string {
  return card.patchLabel
    ?? (card.codemode ? codemodeScriptPreview(card.codemode.code) : toolInputPreview(block.input, resultPatchPath, block.toolName));
}

export function getToolCallInputText(block: ToolCallContent): string {
  return block.rawInput ?? JSON.stringify(block.input, null, 2);
}

const WRITE_VIEW_KEYS = new Set(["path", "file_path", "content"]);

/**
 * A write's file text in place of its JSON: the header already shows the path. Streamed input is
 * still incomplete JSON, and any other argument (a mode, a title) would vanish from this view, so
 * those calls, and an empty file, keep the generic view.
 */
export function getWrittenFileText(block: ToolCallContent): string | null {
  if (block.rawInput !== undefined || !isWriteToolName(block.toolName)) return null;
  const { content } = block.input;
  if (typeof content !== "string" || content === "") return null;
  return Object.keys(block.input).every((key) => WRITE_VIEW_KEYS.has(key)) ? content : null;
}

/**
 * Split diff rows for an apply_patch-style tool call.
 *
 * Prefers parsing the V4A patch document from the call input. The extension's
 * applied result preview contains the complete old/new file with unchanged
 * lines, so it is only used as a fallback when the call input is unavailable.
 * A single call may contain several file operations — each becomes its own
 * file section.
 */
export function getApplyPatchFiles(block: ToolCallContent, result?: ToolResultMessage): SplitDiffFile[] | null {
  if (!isApplyPatchToolName(block.toolName)) return null;

  const fromInput = parseApplyPatchInput(getApplyPatchInputText(block.input, block.rawInput));
  if (fromInput) return fromInput;

  const details = result && !result.isError ? (result as ToolResultMessage & { details?: unknown }).details : undefined;
  if (isRecord(details)) {
    const fromPreview = applyPatchPreviewToFiles(details.preview);
    if (fromPreview) return fromPreview;
  }

  return null;
}

/** Header label listing the files targeted by an apply_patch call. */
export function summarizeApplyPatchInput(block: ToolCallContent): string | null {
  const paths = extractApplyPatchPaths(getApplyPatchInputText(block.input, block.rawInput));
  if (paths.length === 0) return null;
  return paths.join(", ").slice(0, 120);
}

export function getResultDiff(result: ToolResultMessage): ResultDiff | null {
  const details = (result as ToolResultMessage & { details?: unknown }).details;
  if (!isRecord(details)) return null;

  const patch = typeof details.patch === "string" ? details.patch : null;
  if (patch) return { text: patch };

  const diff = typeof details.diff === "string" ? details.diff : null;
  if (diff) return { text: diff };

  return null;
}

/** The file a stacked section is named for: the new path, the one that survives, unless the file was deleted. */
export function stackedFilePath(file: SplitDiffFile): string {
  if (file.newPath && file.newPath !== "/dev/null") return file.newPath;
  return file.oldPath || file.newPath || "";
}

/** The file a result's patch changed, when it changed exactly one. */
export function singlePatchPath(text: string | undefined): string | null {
  if (!text) return null;
  const files = parseUnifiedPatch(text);
  return files?.length === 1 ? stackedFilePath(files[0]) || null : null;
}

/**
 * The model a `read` result says saw a placeholder instead of its image. pi 1.6 keeps this out of the
 * content the model gets and records it in `details.imageUnsupportedByModel` (#12131); its TUI read
 * renderer draws it under the card, collapsed or not.
 */
export function readImageUnsupportedModel(toolName: string, details: unknown): string | null {
  if (toolName !== "read" || !isRecord(details)) return null;
  const model = details.imageUnsupportedByModel;
  return typeof model === "string" && model !== "" ? model : null;
}

/** A line of a patch shown as text, for the colour it gets. */
export type PatchLineKind = "hunk" | "added" | "removed" | "context";

export function patchLineKind(line: string): PatchLineKind {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "added";
  if (line.startsWith("-") && !line.startsWith("---")) return "removed";
  return "context";
}
