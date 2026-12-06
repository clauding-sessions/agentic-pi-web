import { useEffect, useMemo, useRef, useState } from "react";
import { streamRateKey, streamRateStart, streamTokensPerSecond, type StreamRateStart } from "@/lib/transcript/stream-token-rate";
import { estimateUpdatedTokens, getTokenEstimateText, type TokenEstimateCacheEntry } from "@/lib/transcript/token-estimate";
import type { AssistantContentBlock, AssistantMessage } from "@/lib/types";

/** A block of an answer with its place in the message, which keys its timing. */
export interface AnswerBlockItem {
  block: AssistantContentBlock;
  originalIndex: number;
}

const TICK_MS = 300;

/**
 * What a streaming answer's header counts: the tokens written so far, estimated from the blocks'
 * text, the rate they come at, and each block's time in seconds once the next one starts (all
 * of them when the stream ends).
 */
export function useAnswerStreamStats(message: AssistantMessage, blockItems: AnswerBlockItem[], isStreaming: boolean | undefined) {
  const streamStartRef = useRef<StreamRateStart | null>(null);
  const rateKey = streamRateKey(message);
  const streamRateKeyRef = useRef(rateKey);
  streamRateKeyRef.current = rateKey;
  const [tps, setTps] = useState<number | null>(null);
  const blockItemsRef = useRef(blockItems);
  blockItemsRef.current = blockItems;

  // Each block's estimate is kept and updated from the text it gained, not counted again.
  const tokenEstimateCacheRef = useRef<Map<number, TokenEstimateCacheEntry>>(new Map());
  const estimatedTokens = useMemo(() => {
    if (!isStreaming) {
      tokenEstimateCacheRef.current = new Map();
      return 0;
    }
    const nextCache = new Map<number, TokenEstimateCacheEntry>();
    let total = 0;
    for (const { block, originalIndex } of blockItems) {
      const text = getTokenEstimateText(block);
      if (text === null) continue;
      const tokens = estimateUpdatedTokens(tokenEstimateCacheRef.current.get(originalIndex), text);
      nextCache.set(originalIndex, { text, tokens });
      total += tokens;
    }
    tokenEstimateCacheRef.current = nextCache;
    return total;
  }, [blockItems, isStreaming]);
  const estimatedTokensRef = useRef(estimatedTokens);
  estimatedTokensRef.current = estimatedTokens;

  const blockStartTimesRef = useRef<Map<number, number>>(new Map());
  const [blockSeconds, setBlockSeconds] = useState<Map<number, number>>(new Map());

  useEffect(() => {
    if (!isStreaming) {
      // Finalise any un-finished block durations on stream end
      const now = new Date().getTime();
      setBlockSeconds((prev: Map<number, number>) => {
        const next = new Map(prev);
        for (const [idx, start] of blockStartTimesRef.current) {
          if (!next.has(idx)) next.set(idx, Math.round((now - start) / 1000));
        }
        return next;
      });
      streamStartRef.current = null;
      setTps(null);
      return;
    }
    const tick = () => {
      const items = blockItemsRef.current;
      const now = Date.now();

      // Record start time for each block the first time we see it
      items.forEach(({ originalIndex }) => {
        if (!blockStartTimesRef.current.has(originalIndex)) blockStartTimesRef.current.set(originalIndex, now);
      });

      // When a non-last block has a successor already started, finalise its duration
      setBlockSeconds((prev: Map<number, number>) => {
        let changed = false;
        const next = new Map(prev);
        for (let i = 0; i < items.length - 1; i++) {
          const originalIndex = items[i].originalIndex;
          const nextOriginalIndex = items[i + 1].originalIndex;
          const start = blockStartTimesRef.current.get(originalIndex);
          if (!next.has(originalIndex) && start !== undefined) {
            const nextStart = blockStartTimesRef.current.get(nextOriginalIndex) ?? now;
            next.set(originalIndex, Math.round((nextStart - start) / 1000));
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      const tokens = estimatedTokensRef.current;
      if (tokens === 0) return;
      streamStartRef.current ??= streamRateStart(streamRateKeyRef.current, tokens, now);
      const rate = streamTokensPerSecond(streamStartRef.current, tokens, now);
      if (rate !== null) setTps(rate);
    };
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [isStreaming]);

  return {
    estimatedTokens: isStreaming ? Math.round(estimatedTokens) : 0,
    tps: isStreaming ? tps : null,
    blockSeconds,
  };
}
