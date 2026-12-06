// What a session's run hands the chat: its queue, a compaction's result, slash commands, a running
// `!` command, how a run ended, and what the composer gives it. Plain data; useAgentSession keeps the session.
import type { UserMessage } from "./types";

export interface QueuedMessages {
  steering: string[];
  followUp: string[];
}

export interface CompactResultInfo {
  reason: "manual" | "threshold" | "overflow" | "auto" | string;
  tokensBefore: number;
  estimatedTokensAfter: number;
}

export interface SlashCommandInfo {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
  sourceInfo?: {
    path: string;
    source: string;
    scope: "user" | "project" | "temporary";
    origin: "package" | "top-level";
    baseDir?: string;
  };
}

export type BuiltinSlashCommandResult =
  | { handled: false }
  | { handled: true; message?: string; error?: string; action?: "openSessionStats" | "openSettings" | "compact" | "openSideChat" };

/**
 * A `!` command on its way into the transcript: running, or finished during a run, whose
 * result pi holds until the run ends (`recordBashResult`) and writes before `agent_settled`.
 * The first session read after the run's end has it, and the card goes then.
 */
export interface PendingBash {
  command: string;
  excludeFromContext: boolean;
  /** When it started, the card's identity (its expanded state is per card). */
  startedAt: number;
  /** What the command printed so far, the tail of the wrapper's `bash_output` snapshots; the result replaces it. */
  liveOutput?: string;
  result?: { output: string; exitCode?: number; cancelled?: boolean; truncated?: boolean; fullOutputPath?: string };
}

/** How a run ended, for the completion sound and notifications. */
export interface AgentEndInfo {
  /** The session whose run ended; null while a new session has no id yet. */
  sessionId: string | null;
  /** The run was stopped (Esc, Stop, another client's abort), not finished: nothing to announce. */
  aborted: boolean;
  /**
   * Subagents of this session are still at work and will report back with a run of their own:
   * the task is not done yet, so nothing to announce either (#1434).
   */
  subagentsActive?: boolean;
}

export type ThinkingLevelOption = "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ConcreteThinkingLevel = Exclude<ThinkingLevelOption, "auto">;

/**
 * What a fresh composer was told to use instead of the automatic choice. The
 * bar above it moves the composer to another folder by remounting it; these
 * go along with the draft. (The tool preset needs no carrying: a pick is the
 * browser's preference, which every fresh composer starts from.)
 */
export interface NewSessionChoices {
  model: { provider: string; modelId: string } | null;
  thinkingLevel: ConcreteThinkingLevel | null;
}

/** What the controller asks of the composer: its draft, written from outside. */
export interface ChatInputHandle {
  insertText: (text: string) => void;
  setText: (text: string) => void;
  pasteText: (text: string) => void;
  insertIfEmpty: (content: string) => void;
  replaceMessage: (message: UserMessage) => void;
  prependText: (text: string) => void;
  addImages: (files: File[]) => void;
  rekeyDraft: (previousKey: string, nextKey: string) => void;
  restoreSubmission: (text: string, images?: Array<{ data: string; mimeType: string }>, targetDraftKey?: string) => void;
}

export interface AttachedImage {
  data: string;
  mimeType: string;
  previewUrl: string;
}
