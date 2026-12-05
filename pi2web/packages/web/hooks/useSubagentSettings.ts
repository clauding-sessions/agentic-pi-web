// Settings › Agents: the built-in subagents switch and how many subagents run
// at once. A change reaches an open session at its next /reload, offered here.
import { useEffect, useState } from "react";
import { sendAgentCommand } from "@/lib/api/agent";
import { readSubagentSettings, setBuiltInSubagent, setMaxConcurrentSubagents } from "@/lib/api/subagents";
import { errorMessage } from "@/lib/errors";

export function useSubagentSettings(sessionId: string | null, onReloaded: (() => void) | undefined) {
  const [builtInEnabled, setBuiltInEnabled] = useState(false);
  const [maxConcurrent, setMaxConcurrent] = useState(10);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const [reloading, setReloading] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const data = await readSubagentSettings(controller.signal);
        setBuiltInEnabled(data.enabled === true);
        if (typeof data.maxConcurrent === "number") setMaxConcurrent(data.maxConcurrent);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(errorMessage(cause));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, []);

  const toggleBuiltIn = async (enabled: boolean) => {
    setSaving(true);
    setError(null);
    try {
      const data = await setBuiltInSubagent(enabled);
      setBuiltInEnabled(data.enabled === true);
      setReloadNeeded(Boolean(sessionId));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  /** Saves the number typed into the field (`setMaxConcurrent` follows the typing). */
  const saveMaxConcurrent = async (value: number) => {
    setMaxConcurrent(value);
    setError(null);
    try {
      const data = await setMaxConcurrentSubagents(value);
      setMaxConcurrent(data.maxConcurrent ?? value);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  const reloadSession = async () => {
    if (!sessionId) return;
    setReloading(true);
    setError(null);
    try {
      await sendAgentCommand(sessionId, { type: "reload" });
      setReloadNeeded(false);
      onReloaded?.();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setReloading(false);
    }
  };

  return {
    builtInEnabled, maxConcurrent, setMaxConcurrent, loading, saving, error, reloadNeeded, reloading,
    toggleBuiltIn, saveMaxConcurrent, reloadSession,
  };
}
