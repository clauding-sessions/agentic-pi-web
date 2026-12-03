// One `pi auth login <provider>` in a terminal, as the event stream Pi Web's
// login panel reads (PLAN §8 E30). pi stores the credential in auth.json
// itself; Pi2Web reads its terminal text (login-output.ts) and types the
// user's answers. A question pi asks gets a token; the answer posted with that
// token is typed into the terminal once pi shows the question, never before
// (an answer to a sign-in URL can arrive while pi still prints). Answers are
// one line of printable text, so no answer can type a second one.
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { quietBrowserDir } from "../quiet-browser.ts";
import { LoginOutput, type LoginEvent } from "./login-output.ts";

export type LoginStreamEvent =
  | { type: "auth"; url: string; instructions: string | null; token: string }
  | { type: "device_code"; userCode: string; verificationUri: string; intervalSeconds: null; expiresInSeconds: null }
  | { type: "prompt_request"; message: string; placeholder: string | null; token: string }
  | { type: "select_request"; message: string; options: { id: string; label: string }[]; token: string }
  | { type: "progress"; message: string }
  | { type: "success" }
  | { type: "error"; message: string }
  | { type: "cancelled" };

export interface LoginStart {
  provider: string;
  /** `--api-key`: the provider's API key login instead of its account sign-in. */
  apiKey: boolean;
  spawn(args: readonly string[], options: { cwd: string; env: Record<string, string> }): ChildProcess;
  /** The PATH pi gets, after the no-op browser opener. */
  path: string;
  timeoutMs: number;
  onEvent(event: LoginStreamEvent): void;
  /** pi exited, `saved` when it stored a credential; the flow reports its end once this settles (Pi2Web's pi starts afresh). */
  onExit?(saved: boolean): Promise<void> | void;
  /** Quiet this long and pi is waiting for an answer. */
  idleMs?: number;
}

export type AnswerResult = "ok" | "unknown" | "invalid";

const MAX_ANSWER = 8192;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;
const STOP_GRACE_MS = 2_000;
const MAX_OUTPUT_LINE = 500;
/** `pi auth login` composes pi's providers without extensions (pi 1.7). */
export const EXTENSION_PROVIDER = "pi signs in to a provider an extension adds only in its terminal app (/login).";

const byToken = new Map<string, LoginFlow>();

/** The flow waiting for an answer with this token. */
export function answerLogin(provider: string, token: string, code: string): AnswerResult {
  const flow = byToken.get(token);
  if (!flow || flow.provider !== provider) return "unknown";
  return flow.answer(token, code);
}

export class LoginFlow {
  readonly provider: string;
  private readonly start: LoginStart;
  private readonly output = new LoginOutput();
  private child: ChildProcess | undefined;
  private ended = false;
  private saved = false;
  private cancelSeen = false;
  private failure: string | undefined;
  private lastLine: string | undefined;
  /** The question pi asks, or will ask once it finishes printing a sign-in URL. */
  private open: { token: string; shown: boolean; queued?: string } | undefined;
  private readonly tokens = new Set<string>();
  private idleTimer: NodeJS.Timeout | undefined;
  private deadline: NodeJS.Timeout | undefined;
  private dirs: string[] = [];

  private constructor(start: LoginStart) {
    this.provider = start.provider;
    this.start = start;
  }

  /** Starts pi; events go to `start.onEvent` until one of success, error or cancelled. */
  static async begin(start: LoginStart): Promise<LoginFlow> {
    const flow = new LoginFlow(start);
    await flow.run();
    return flow;
  }

  private async run(): Promise<void> {
    try {
      const noOpen = await quietBrowserDir();
      const cwd = await mkdtemp(join(tmpdir(), "p2w-login-"));
      this.dirs = [noOpen, cwd];
      const args = ["auth", "login", this.provider, ...(this.start.apiKey ? ["--api-key"] : [])];
      this.child = this.start.spawn(args, { cwd, env: { PATH: `${noOpen}${delimiter}${this.start.path}` } });
    } catch {
      this.cleanup();
      this.finish({ type: "error", message: "pi could not be started." });
      return;
    }
    const child = this.child;
    this.deadline = setTimeout(() => this.cancel({ type: "error", message: "The sign-in timed out." }), this.start.timeoutMs);
    this.deadline.unref();
    child.stdin?.on("error", () => {});
    child.stdout?.on("data", (chunk: Buffer) => this.read(chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => this.read(chunk.toString("utf8")));
    child.on("error", () => {
      this.cleanup();
      this.finish({ type: "error", message: "pi could not be started." });
    });
    child.on("close", (code) => void this.exited(code));
  }

  /** The answer to the question with this token: typed now, or once pi asks it. */
  answer(token: string, code: string): AnswerResult {
    const open = this.open;
    if (this.ended || open?.token !== token) return "unknown";
    // A blank answer is one too ("blank for github.com").
    const text = code.trim();
    if (text.length > MAX_ANSWER || CONTROL.test(text)) return "invalid";
    this.forget(token);
    if (open.shown) {
      this.open = undefined;
      this.type(text);
    } else {
      open.queued = text;
    }
    return "ok";
  }

  /** Stops pi (Ctrl+C, then end of input, then SIGTERM to its group); the stream ends with `event`. */
  cancel(event: LoginStreamEvent = { type: "cancelled" }): void {
    if (this.ended) return;
    this.finish(event);
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.stdin?.write("\x03");
      child.stdin?.end();
    } catch {
      // Its terminal is gone; the signal below stops it.
    }
    const timer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }, STOP_GRACE_MS);
    timer.unref();
  }

  private read(text: string): void {
    for (const event of this.output.push(text)) this.handle(event);
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      for (const event of this.output.idle()) this.handle(event);
    }, this.start.idleMs ?? 250);
    this.idleTimer.unref();
  }

  private handle(event: LoginEvent): void {
    if (this.ended) return;
    switch (event.type) {
      case "auth": {
        const token = this.ask(false);
        this.emit({ type: "auth", url: event.url, instructions: event.instructions, token });
        return;
      }
      case "prompt": {
        // The paste prompt after a sign-in URL answers to the URL's token.
        const open = this.open;
        if (open && !open.shown) {
          open.shown = true;
          if (open.queued !== undefined) {
            this.open = undefined;
            this.type(open.queued);
            return;
          }
          this.emit({ type: "prompt_request", message: event.message, placeholder: event.placeholder, token: open.token });
          return;
        }
        const token = this.ask(true);
        this.emit({ type: "prompt_request", message: event.message, placeholder: event.placeholder, token });
        return;
      }
      case "select": {
        const token = this.ask(true);
        this.emit({ type: "select_request", message: event.message, options: event.options, token });
        return;
      }
      case "device_code":
        this.emit({ type: "device_code", userCode: event.userCode, verificationUri: event.verificationUri, intervalSeconds: null, expiresInSeconds: null });
        return;
      case "progress":
        this.lastLine = event.message.slice(0, MAX_OUTPUT_LINE);
        this.emit({ type: "progress", message: this.lastLine });
        return;
      case "saved":
        // pi refreshes the provider's catalog before it exits (at most 15 s); success waits for it.
        this.saved = true;
        return;
      case "failed":
        this.failure = /^Unknown provider "/.test(event.message) ? EXTENSION_PROVIDER : event.message.slice(0, MAX_OUTPUT_LINE);
        return;
      case "cancelled":
        this.cancelSeen = true;
        return;
    }
  }

  /** A new question; the one before it is no longer asked. */
  private ask(shown: boolean): string {
    if (this.open) this.forget(this.open.token);
    const token = `${this.provider}-${randomUUID()}`;
    this.open = { token, shown };
    this.tokens.add(token);
    byToken.set(token, this);
    return token;
  }

  private forget(token: string): void {
    this.tokens.delete(token);
    byToken.delete(token);
  }

  private type(text: string): void {
    try {
      this.child?.stdin?.write(`${text}\r`);
    } catch {
      // pi exited; its close reports the outcome.
    }
  }

  private emit(event: LoginStreamEvent): void {
    try {
      this.start.onEvent(event);
    } catch {
      // A closed stream: the flow still ends by pi's exit or the timeout.
    }
  }

  private finish(event: LoginStreamEvent): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.idleTimer);
    clearTimeout(this.deadline);
    for (const token of this.tokens) byToken.delete(token);
    this.tokens.clear();
    this.open = undefined;
    this.emit(event);
  }

  private async exited(code: number | null): Promise<void> {
    for (const event of this.output.push("\n")) this.handle(event);
    this.cleanup();
    clearTimeout(this.idleTimer);
    if (code === 0) this.saved = true;
    try {
      await this.start.onExit?.(this.saved);
    } catch {
      // The credential is stored or not either way.
    }
    if (this.saved) this.finish({ type: "success" });
    else if (this.cancelSeen) this.finish({ type: "cancelled" });
    else this.finish({ type: "error", message: this.failure ?? this.lastLine ?? "pi could not sign in." });
  }

  private cleanup(): void {
    for (const dir of this.dirs.splice(0)) void rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
