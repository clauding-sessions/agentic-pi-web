// Pi sessions that run outside Pi2Web (the pi CLI) for the Pi Session Trigger (07 §7).
// Pi2Web's own wrappers publish their events directly (session-events.ts); a CLI process only
// writes its session file. This watcher reads what such files append and publishes the same
// events: a new file is `sessionCreated`, a run that ended (last entry an assistant message with
// a final stop reason, then quiet for a moment) is `runFinished` or `runFailed`.
//
// One watcher per process, shared by every active trigger that wants CLI sessions (ref-counted).

import { closeSync, existsSync, openSync, readdirSync, readSync, statSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { publishSessionEvent, subscribeSessionEvents, type SessionEvent } from "./session-events.ts";

/** Quiet time after a final assistant message before a run counts as settled. */
export const CLI_SETTLE_MS = 2000;
/** A Pi2Web wrapper wrote this file recently: its own events cover it. */
const P2W_GRACE_MS = 60_000;
const MAX_READ_BYTES = 64 * 1024 * 1024;

interface FileState {
  offset: number;
  /** Bytes after the last newline, kept until the line is complete. */
  rest: string;
  sessionId?: string;
  cwd?: string;
  name?: string;
  model?: string;
  costUsd: number;
  tokens: SessionEvent["tokens"];
  last?: { role: string; stopReason?: string; errorMessage?: string; text?: string };
  lastAssistantText?: string;
  timer?: ReturnType<typeof setTimeout>;
  /** An old file: the part before `offset` is read for its totals at the first change. */
  prefixPending?: boolean;
}

function emptyState(offset: number): FileState {
  return { offset, rest: "", costUsd: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block && typeof block === "object" && (block as { type?: string }).type === "text").map((block) => String((block as { text?: unknown }).text ?? "")).join("");
}

/** Folds complete JSONL lines into the state; returns whether a header was among them. */
export function applyLines(state: FileState, text: string): { header: boolean } {
  const combined = state.rest + text;
  const end = combined.lastIndexOf("\n");
  state.rest = end < 0 ? combined : combined.slice(end + 1);
  let header = false;
  if (end < 0) return { header };
  for (const line of combined.slice(0, end).split("\n")) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    switch (entry.type) {
      case "session":
        header = true;
        if (typeof entry.id === "string") state.sessionId = entry.id;
        if (typeof entry.cwd === "string") state.cwd = entry.cwd;
        break;
      case "session_info":
        if (typeof entry.name === "string") state.name = entry.name;
        break;
      case "model_change":
        if (typeof entry.provider === "string" && typeof entry.modelId === "string") state.model = `${entry.provider}/${entry.modelId}`;
        break;
      case "message": {
        const message = entry.message as { role?: string; content?: unknown; stopReason?: string; errorMessage?: string; provider?: string; model?: string; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } } } | undefined;
        if (!message?.role) break;
        if (message.role === "assistant") {
          const usage = message.usage;
          if (usage) {
            state.tokens = {
              input: state.tokens.input + (usage.input ?? 0),
              output: state.tokens.output + (usage.output ?? 0),
              cacheRead: state.tokens.cacheRead + (usage.cacheRead ?? 0),
              cacheWrite: state.tokens.cacheWrite + (usage.cacheWrite ?? 0),
            };
            if (typeof usage.cost?.total === "number" && Number.isFinite(usage.cost.total)) state.costUsd += usage.cost.total;
          }
          if (message.provider && message.model) state.model = `${message.provider}/${message.model}`;
          const text = textOf(message.content);
          if (text) state.lastAssistantText = text;
          state.last = { role: "assistant", ...(message.stopReason ? { stopReason: message.stopReason } : {}), ...(message.errorMessage ? { errorMessage: message.errorMessage } : {}) };
        } else {
          state.last = { role: message.role };
        }
        break;
      }
      default:
        break;
    }
  }
  return { header };
}

/** The run ended with this entry: a final answer, an error or an abort (not a tool call). */
export function settledOutcome(state: FileState): "runFinished" | "runFailed" | "aborted" | undefined {
  const last = state.last;
  if (last?.role !== "assistant" || !last.stopReason || last.stopReason === "toolUse") return undefined;
  if (last.stopReason === "error") return "runFailed";
  if (last.stopReason === "aborted") return "aborted";
  return "runFinished";
}

function readRange(path: string, from: number, to: number): string {
  const length = Math.min(to - from, MAX_READ_BYTES);
  if (length <= 0) return "";
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, from);
    return buffer.subarray(0, read).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function listSessionFiles(root: string): string[] {
  const files: string[] = [];
  let dirs;
  try {
    dirs = readdirSync(root, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const dir of dirs) {
    if (dir.isFile() && dir.name.endsWith(".jsonl")) files.push(join(root, dir.name));
    if (!dir.isDirectory()) continue;
    try {
      for (const entry of readdirSync(join(root, dir.name), { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(join(root, dir.name, entry.name));
      }
    } catch {
      // a folder that vanished
    }
  }
  return files;
}

export interface CliSessionWatcherOptions {
  sessionsDir: string;
  /** Whether Pi2Web runs this session itself right now (its wrapper publishes). */
  isPiWebSession?: (sessionId: string) => boolean;
  settleMs?: number;
}

export class CliSessionWatcher {
  private readonly files = new Map<string, FileState>();
  private watcher: FSWatcher | undefined;
  private readonly piWebWrites = new Map<string, number>();
  private readonly unsubscribe: () => void;
  private readonly settleMs: number;

  private readonly options: CliSessionWatcherOptions;

  constructor(options: CliSessionWatcherOptions) {
    this.options = options;
    this.settleMs = options.settleMs ?? CLI_SETTLE_MS;
    // Files that exist now are old: only what they append from here on counts.
    for (const path of listSessionFiles(options.sessionsDir)) {
      try {
        this.files.set(path, { ...emptyState(statSync(path).size), prefixPending: true });
      } catch {
        // gone meanwhile
      }
    }
    // Pi2Web's own events: their files are left to the wrappers.
    this.unsubscribe = subscribeSessionEvents((event) => {
      if (event.source !== "cli") this.piWebWrites.set(event.sessionPath, Date.now());
    });
    this.start();
  }

  private start(): void {
    if (!existsSync(this.options.sessionsDir)) return;
    try {
      this.watcher = watch(this.options.sessionsDir, { recursive: true, persistent: false }, (_type, name) => {
        if (!name || !String(name).endsWith(".jsonl")) return;
        this.changed(join(this.options.sessionsDir, String(name)));
      });
      this.watcher.on("error", () => {
        this.watcher?.close();
        this.watcher = undefined;
      });
    } catch {
      this.watcher = undefined;
    }
  }

  /** Reads what the file appended; public for tests and for platforms without recursive watch. */
  changed(path: string): void {
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      const gone = this.files.get(path);
      if (gone?.timer) clearTimeout(gone.timer);
      this.files.delete(path);
      return;
    }
    let state = this.files.get(path);
    const isNew = !state;
    if (!state) {
      state = emptyState(0);
      this.files.set(path, state);
    }
    if (size < state.offset) {
      // Rewritten (pi rewrites a file on some operations): read it again without events for old entries.
      Object.assign(state, emptyState(0), { prefixPending: false });
      applyLines(state, readRange(path, 0, size));
      state.offset = size;
      state.rest = "";
      return;
    }
    if (state.prefixPending) {
      // The totals of an old file include what it held before the watcher started.
      state.prefixPending = false;
      const prefix = readRange(path, 0, state.offset);
      applyLines(state, prefix.slice(0, prefix.lastIndexOf("\n") + 1));
      state.last = undefined;
    }
    if (size === state.offset) return;
    const appended = readRange(path, state.offset, size);
    state.offset = size;
    const { header } = applyLines(state, appended);
    if (isNew && header) this.publish(path, state, "sessionCreated");
    if (state.timer) clearTimeout(state.timer);
    if (settledOutcome(state)) {
      state.timer = setTimeout(() => {
        state.timer = undefined;
        const outcome = settledOutcome(state);
        if (outcome === "runFinished" || outcome === "runFailed") this.publish(path, state, outcome);
        // A settled run is reported once; the next run starts with a user message.
        if (outcome) state.last = undefined;
      }, this.settleMs);
      state.timer.unref?.();
    }
  }

  private publish(path: string, state: FileState, event: SessionEvent["event"]): void {
    if (!state.sessionId) return;
    const piWebAt = this.piWebWrites.get(path);
    if (piWebAt !== undefined && Date.now() - piWebAt < P2W_GRACE_MS) return;
    if (this.options.isPiWebSession?.(state.sessionId)) return;
    publishSessionEvent({
      event,
      sessionId: state.sessionId,
      sessionPath: path,
      cwd: state.cwd ?? "",
      ...(state.name ? { name: state.name } : {}),
      ...(state.model ? { model: state.model } : {}),
      ...(event !== "sessionCreated" && state.lastAssistantText ? { lastAssistantText: state.lastAssistantText.slice(0, 20_000) } : {}),
      costUsd: state.costUsd,
      tokens: { ...state.tokens },
      ...(event === "runFailed" ? { error: state.last?.errorMessage ?? "The run failed" } : {}),
      at: new Date().toISOString(),
      source: "cli",
    });
  }

  close(): void {
    this.watcher?.close();
    this.watcher = undefined;
    this.unsubscribe();
    for (const state of this.files.values()) if (state.timer) clearTimeout(state.timer);
    this.files.clear();
  }
}

// ---- one shared watcher, ref-counted by the triggers that want it ---------------------------

const KEY = Symbol.for("pi-web.workflowCliSessionWatcher");
type Shared = { watcher: CliSessionWatcher; users: number; dir: string };

export function acquireCliSessionWatcher(options: CliSessionWatcherOptions): () => void {
  const scope = globalThis as Record<symbol, Shared | undefined>;
  let shared = scope[KEY];
  if (shared && shared.dir !== options.sessionsDir) {
    shared.watcher.close();
    shared = undefined;
  }
  if (!shared) {
    shared = { watcher: new CliSessionWatcher(options), users: 0, dir: options.sessionsDir };
    scope[KEY] = shared;
  }
  shared.users += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = scope[KEY];
    if (!current) return;
    current.users -= 1;
    if (current.users <= 0) {
      current.watcher.close();
      scope[KEY] = undefined;
    }
  };
}
