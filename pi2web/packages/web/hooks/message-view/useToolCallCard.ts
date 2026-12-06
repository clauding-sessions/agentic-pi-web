import { useMemo, useState } from "react";
import { editPreviewFile } from "@/lib/tools/edit-preview";
import { parseStreamingJson } from "@/lib/transcript/streaming-json";
import { isToolCallExpanded, setToolCallExpanded } from "@/lib/tools/tool-call-expansion";
import { singlePatchPath, toolCallCard, toolCallPreview } from "@/lib/tools/tool-call-card";
import { toolFieldsOfInput } from "@/lib/tools/tool-fields";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";

/**
 * A tool card's controller: open or closed (remembered per call), and what the open card shows.
 * `notRun`: the message ended aborted or in an error, so pi ran none of its calls and no result
 * will come (pi-agent-core's agent loop).
 */
export function useToolCallCard(block: ToolCallContent, result: ToolResultMessage | undefined, notRun: boolean | undefined) {
  const [expanded, setExpanded] = useState(() => isToolCallExpanded(block.toolCallId));
  const toggleExpanded = () => {
    const next = !expanded;
    setToolCallExpanded(block.toolCallId, next);
    setExpanded(next);
  };
  const card = toolCallCard(block, result);

  const resultDiffText = card.resultDiff?.text;
  const resultPatchPath = useMemo(() => singlePatchPath(resultDiffText), [resultDiffText]);

  // An edit whose arguments are complete and whose result has not arrived yet:
  // the diff its edits make, until the result's own diff replaces it (#1625).
  // A call that will never run (its message aborted or failed) gets none: pi's
  // TUI gives it an error result instead of a preview.
  const editPreviewInput = expanded && card.isEditTool && !card.streamingInput && !result && !notRun ? block.input : null;
  const editPreview = useMemo(() => {
    const file = editPreviewInput === null ? null : editPreviewFile(editPreviewInput);
    return file ? [file] : null;
  }, [editPreviewInput]);

  // Flat arguments as rows instead of a JSON blob, unless the card has a view of
  // its own (a write's file text, codemode, an applied patch). See `lib/tools/tool-fields.ts`.
  // Input still streaming goes through pi's own partial parse, the arguments its
  // TUI draws live, so a multi-line command shows its lines before the call ends.
  const toolFields =
    expanded && card.writtenFileText === null && card.codemode === null && card.patchFiles === null
      ? toolFieldsOfInput(card.streamingInput ? parseStreamingJson(block.rawInput) : block.input)
      : null;

  // The input shows only when no richer view replaces it: an edit's diff (its result's or its
  // preview) or an applied patch's files.
  const showsInput = expanded
    && (card.streamingInput || !card.isEditTool || (!result && !notRun && !editPreview))
    && !card.patchFiles;

  return {
    card,
    expanded,
    toggleExpanded,
    preview: card.streamingInput ? null : toolCallPreview(block, card, resultPatchPath),
    editPreview,
    toolFields,
    showsInput,
  };
}

export type ToolCallCardController = ReturnType<typeof useToolCallCard>;
