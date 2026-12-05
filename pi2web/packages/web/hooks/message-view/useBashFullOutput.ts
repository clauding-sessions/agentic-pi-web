import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { bashOutputUrl, readBashOutput } from "@/lib/api/agent";
import type { BashExecutionMessage } from "@/lib/types";

/**
 * A user-run command's whole output. pi keeps the end of a long output (2000 lines or 50KB) and
 * writes all of it to a temp file; this reads that file on request, or links it for download.
 */
export type BashFullOutput = ReturnType<typeof useBashFullOutput>;

export function useBashFullOutput(message: BashExecutionMessage, sessionId: string | undefined) {
  const { t } = useI18n();
  const [output, setOutput] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const path = sessionId ? message.fullOutputPath : undefined;
  // The same file through a link: `&download=1` streams it.
  const url = sessionId && path ? bashOutputUrl(sessionId, path) : null;

  async function load() {
    if (!sessionId || !path) return;
    setLoading(true);
    setError(null);
    try {
      const result = await readBashOutput(sessionId, path);
      if (result.ok) {
        setOutput(result.output);
      } else {
        // 413: past the inline limit, the download still streams it.
        setError(t(result.status === 413 ? "chat.fullOutputTooLarge" : "chat.fullOutputUnavailable"));
      }
    } catch {
      setError(t("chat.fullOutputUnavailable"));
    } finally {
      setLoading(false);
    }
  }

  return { output, loading, error, url, load };
}
