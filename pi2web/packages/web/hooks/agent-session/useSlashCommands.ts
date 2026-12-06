// The session's slash commands (extensions', prompt templates', skills') for the composer's palette,
// and the completions of a command's argument.
import { useCallback, useRef, useState } from "react";
import type { SlashCommandInfo } from "@/lib/agent-session/agent-session-types";
import { sendAgentCommand } from "@/lib/api/agent";
import type { SessionRuntime } from "./useSessionRuntime";

type SlashCommandsResponse = {
  commands?: SlashCommandInfo[];
};

interface Options {
  sessionIdRef: SessionRuntime["sessionIdRef"];
  ensureNewSession: () => Promise<string | null>;
  withSessionStartStream: <T>(sid: string, request: () => Promise<T>) => Promise<T>;
}

export function useSlashCommands({ sessionIdRef, ensureNewSession, withSessionStartStream }: Options) {
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [slashCommandsLoading, setSlashCommandsLoading] = useState(false);
  // The command list as last loaded, and the get_commands request under way, if
  // any. A bare /mcp reads them to tell whose /mcp it is (handleBuiltinSlashCommand).
  // The generation moves on with every request and every clear, and only a request
  // still current writes its answer: one that set_tools outdated (or a newer request)
  // would otherwise put back the list of a session that is no longer there.
  const slashCommandsRef = useRef<SlashCommandInfo[]>([]);
  const slashCommandsLoadRef = useRef<Promise<SlashCommandInfo[] | null> | null>(null);
  const slashCommandsGenerationRef = useRef(0);

  const replaceSlashCommands = useCallback((commands: SlashCommandInfo[]) => {
    slashCommandsRef.current = commands;
    setSlashCommands(commands);
  }, []);

  // The session's tools changed (set_tools may have rebuilt it as Chat only): forget the
  // list and the request under way, so the next reader asks the session as it is now.
  const clearSlashCommands = useCallback(() => {
    slashCommandsGenerationRef.current += 1;
    slashCommandsLoadRef.current = null;
    replaceSlashCommands([]);
  }, [replaceSlashCommands]);

  // Null when get_commands failed, which an empty list (a Chat-only session's) must not be mistaken for.
  const requestSlashCommands = useCallback((): Promise<SlashCommandInfo[] | null> => {
    const generation = ++slashCommandsGenerationRef.current;
    const current = () => slashCommandsGenerationRef.current === generation;
    const load = (async () => {
      const sid = sessionIdRef.current ?? await ensureNewSession();
      if (!sid) {
        if (current()) replaceSlashCommands([]);
        return [] as SlashCommandInfo[];
      }
      setSlashCommandsLoading(true);
      try {
        const data = await withSessionStartStream(sid, () => sendAgentCommand<SlashCommandsResponse>(sid, { type: "get_commands" }));
        const commands = data?.commands ?? [];
        if (current()) replaceSlashCommands(commands);
        return commands;
      } catch (e) {
        console.error("Failed to load slash commands:", e);
        if (current()) replaceSlashCommands([]);
        return null;
      } finally {
        // A newer request under way keeps the palette's "Loading" until it answers.
        if (current() || !slashCommandsLoadRef.current) setSlashCommandsLoading(false);
      }
    })();
    slashCommandsLoadRef.current = load;
    const settle = () => {
      if (slashCommandsLoadRef.current === load) slashCommandsLoadRef.current = null;
    };
    load.then(settle, settle);
    return load;
  }, [ensureNewSession, replaceSlashCommands, sessionIdRef, withSessionStartStream]);

  const loadSlashCommands = useCallback(async () => (await requestSlashCommands()) ?? [], [requestSlashCommands]);

  const requestArgumentCompletions = useCallback(async (name: string, prefix: string, signal: AbortSignal) => {
    const sid = sessionIdRef.current ?? await ensureNewSession();
    if (!sid || signal.aborted || sid !== sessionIdRef.current) return null;
    const data = await withSessionStartStream(sid, () => sendAgentCommand<Array<{ value: string; label: string; description?: string }> | null>(sid, {
      type: "get_argument_completions",
      name,
      prefix,
    }, { signal }));
    return signal.aborted || sid !== sessionIdRef.current ? null : data;
  }, [ensureNewSession, sessionIdRef, withSessionStartStream]);

  // The list a bare /mcp is decided by: the request under way (the palette starts
  // one as "/mcp" is typed, often still unanswered at Enter), else the list already
  // loaded, else a new request. Null when it cannot be read: guessing would either
  // swallow another extension's /mcp or send one Settings should have taken.
  const slashCommandsForMcp = useCallback(async (): Promise<SlashCommandInfo[] | null> => {
    const pending = slashCommandsLoadRef.current;
    const known = slashCommandsRef.current;
    if (!pending && known.length > 0) return known;
    const loaded = await (pending ?? requestSlashCommands()).catch(() => null);
    return loaded ?? (known.length > 0 ? known : null);
  }, [requestSlashCommands]);

  return {
    slashCommands, slashCommandsLoading,
    clearSlashCommands, loadSlashCommands, requestArgumentCompletions, slashCommandsForMcp,
  };
}
