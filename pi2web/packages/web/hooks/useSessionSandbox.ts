// The composer's sandbox switch (T8.1). An open session shows the choice its
// file records (the detail's `sandbox`), refined by the bridge once pi runs it
// (get_sandbox: on, or unavailable with a reason); changing it is set_sandbox,
// which the server refuses during a run or when the sandbox cannot start. A new
// session starts from its project's choice in Settings › Sandbox and sends it
// with /api/agent/new; until the page knows that choice it sends none, and the
// server applies the project's (T8.1/11). A refusal is shown in the switch's menu.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sendAgentCommand } from "@/lib/api/agent";
import { errorMessage } from "@/lib/errors";
import { projectSandbox, type SandboxChoice } from "@pi2web/shared/sandbox-project";
import { SANDBOX_OFF, withProjectSandbox, type SandboxStatus } from "@/lib/settings/sandbox";
import { readSandboxSettings, saveSandboxSettings } from "@/lib/api/sandbox";

interface Options {
  isNew: boolean;
  /** The new session's project folder, or the open session's. */
  cwd: string | null;
  sessionIdRef: { readonly current: string | null };
}

/** What the composer's switch shows and does (components/SandboxControl.tsx). */
export interface SandboxControlState {
  sandbox: SandboxStatus;
  changing: boolean;
  /** Why the last change or save failed, until the next one. */
  error: string | null;
  /** The project's choice for new sessions, once read. */
  projectChoice: SandboxChoice | null;
  onChange: (choice: SandboxChoice) => void;
  onSaveProjectChoice: (choice: SandboxChoice) => void;
}

const sameChoice = (a: SandboxChoice, b: SandboxChoice) => a.enabled === b.enabled && (!a.enabled || a.network === b.network);

export function useSessionSandbox({ isNew, cwd, sessionIdRef }: Options) {
  const [sandbox, setSandbox] = useState<SandboxStatus>(SANDBOX_OFF);
  const [projectChoice, setProjectChoice] = useState<SandboxChoice | null>(null);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new session's choice the user made: the project's choice no longer replaces it.
  const touchedRef = useRef(false);
  // The switch shows a choice the page knows: the project's, read, or the user's.
  const knownRef = useRef(false);
  // The session the bridge's last answer is about.
  const answeredSidRef = useRef<string | null>(null);
  const sandboxRef = useRef(sandbox);
  sandboxRef.current = sandbox;

  // The project's choice: the start of a new session, and the mark in the menu.
  useEffect(() => {
    touchedRef.current = false;
    knownRef.current = false;
    setProjectChoice(null);
    if (!cwd) return;
    const controller = new AbortController();
    readSandboxSettings(controller.signal)
      .then((body) => {
        const choice = projectSandbox(body.settings.projects, cwd);
        setProjectChoice(choice);
        if (isNew && !touchedRef.current) setSandbox({ ...choice, state: undefined });
        knownRef.current = true;
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [cwd, isNew]);

  /** The choice session `sid`'s file records (its detail); off when it records none. */
  const applyStoredSandbox = useCallback((sid: string, stored: SandboxChoice | undefined) => {
    const next = stored ?? { enabled: false, network: true };
    setSandbox((current) =>
      // The bridge's answer about the same session and choice is newer than the file's.
      answeredSidRef.current === sid && current.state !== undefined && sameChoice(current, next) ? current : { ...next, state: next.enabled ? undefined : "off" },
    );
    if (answeredSidRef.current !== sid) answeredSidRef.current = null;
  }, []);

  /** The bridge's answer, once pi runs the session. */
  const refreshSandbox = useCallback(async (sid: string) => {
    try {
      const status = await sendAgentCommand<SandboxStatus>(sid, { type: "get_sandbox" });
      if (status && sessionIdRef.current === sid) {
        answeredSidRef.current = sid;
        setSandbox(status);
      }
    } catch {
      // No bridge yet: the file's choice stays on screen.
    }
  }, [sessionIdRef]);

  /** What /api/agent/new gets: the choice on screen, or none while the project's is unknown. */
  const newSessionSandbox = useCallback((): SandboxChoice | undefined => {
    if (!knownRef.current) return undefined;
    const { enabled, network } = sandboxRef.current;
    return { enabled, network };
  }, []);

  const changeSandbox = useCallback(async (choice: SandboxChoice) => {
    const sid = sessionIdRef.current;
    setError(null);
    if (!sid) {
      touchedRef.current = true;
      knownRef.current = true;
      setSandbox({ ...choice, state: undefined });
      return;
    }
    setChanging(true);
    try {
      const status = await sendAgentCommand<SandboxStatus>(sid, { type: "set_sandbox", ...choice });
      if (sessionIdRef.current === sid) {
        answeredSidRef.current = sid;
        setSandbox(status);
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setChanging(false);
    }
  }, [sessionIdRef]);

  /** Makes `choice` the project's choice for its new sessions. */
  const saveProjectSandbox = useCallback(async (choice: SandboxChoice) => {
    if (!cwd) return;
    setError(null);
    try {
      const { settings } = await readSandboxSettings();
      const saved = await saveSandboxSettings(withProjectSandbox(settings, cwd, choice));
      setProjectChoice(projectSandbox(saved.settings.projects, cwd));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [cwd]);

  const sandboxControl = useMemo<SandboxControlState>(
    () => ({ sandbox, changing, error, projectChoice, onChange: (choice) => void changeSandbox(choice), onSaveProjectChoice: (choice) => void saveProjectSandbox(choice) }),
    [sandbox, changing, error, projectChoice, changeSandbox, saveProjectSandbox],
  );
  return { sandboxControl, applyStoredSandbox, refreshSandbox, newSessionSandbox };
}
