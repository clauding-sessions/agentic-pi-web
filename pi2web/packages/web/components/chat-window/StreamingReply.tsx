// The reply being streamed: the one part of the chat a chunk re-renders.
import { memo, useLayoutEffect } from "react";
import { selectStreamingMessage, useStreamingSelector } from "@/hooks/useStreamingSelector";
import type { FileLinkTarget } from "@/lib/markdown/file-links";
import { streamRateKey } from "@/lib/transcript/stream-token-rate";
import type { StreamingStore } from "@/lib/transcript/streaming-message";
import type { ToolResultMessage } from "@/lib/types";
import { MessageView } from "../MessageView";

export const StreamingReply = memo(function StreamingReply({ store, onCommit, toolResults, modelNames, cwd, onOpenFile, onOpenSubagent }: {
  store: StreamingStore;
  /** Runs after each chunk is in the DOM. */
  onCommit: () => void;
  toolResults: Map<string, ToolResultMessage>;
  modelNames: Record<string, string>;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  onOpenSubagent?: (sessionId: string, label: string) => void;
}) {
  const message = useStreamingSelector(store, selectStreamingMessage);
  useLayoutEffect(onCommit, [message, onCommit]);
  if (!message) return null;
  return <MessageView key={streamRateKey(message)} message={message} toolResults={toolResults} isStreaming modelNames={modelNames} cwd={cwd} onOpenFile={onOpenFile} onOpenSubagent={onOpenSubagent} />;
});
