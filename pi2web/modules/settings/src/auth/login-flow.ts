// One `pi auth login` in a pseudo-terminal (ProcessManager.spawnTerminal):
// its steps go to the page, each question with a fresh one-time token, and
// the page's answer goes to pi's terminal. pi stores the credential itself.
// See PLAN §8 E30.
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { quietBrowserDir } from "../quiet-browser.ts";
import { LoginOutput, type LoginOutcome, type LoginStep } from "./login-output.ts";

/** A step as the page gets it: questions and the sign-in URL carry the token their answer must name. */
export type TokenStep = LoginStep & { token?: string };

export type LoginSpawn = (args: readonly string[], options: { cwd: string; env: Record<string, string> }) => ChildProcess;

export interface LoginStart {
  provider: string;
  /** `--api-key`: save a key instead of signing in with an account. */
  apiKey: boolean;
  spawn: LoginSpawn;
  /** The server's PATH, behind which pi finds no browser to open. */
  path: string;
  timeoutMs: number;
  onStep: (step: TokenStep) => void;
}

/** Output pauses this long before a line without its newline counts as a question. */
const IDLE_MS = 150;
const KILL_AFTER_MS = 2_000;
export const MAX_ANSWER_LENGTH = 4_000;

/** An answer that is one line of text a terminal takes as typed: no control characters (a CR would answer the next question too). */
// eslint-disable-next-line no-control-regex
export const isTerminalAnswer = (value: string) => value.length <= MAX_ANSWER_LENGTH && !/[\x00-\x1f\x7f]/.test(value);

export class LoginFlow {
  readonly provider: string;
  readonly done: Promise<LoginOutcome>;
  /** The token the current question's answer must carry; the sign-in URL's token stays valid for the paste question after it. */
  private token: string | undefined;
  private waiting = false;
  private queued: string | undefined;
  private cancelled: LoginOutcome | undefined;
  private child: ChildProcess | undefined;
  private output: LoginOutput | undefined;

  private constructor(provider: string, done: (flow: LoginFlow) => Promise<LoginOutcome>) {
    this.provider = provider;
    this.done = done(this);
  }

  static start(start: LoginStart): LoginFlow {
    return new LoginFlow(start.provider, (flow) => flow.run(start));
  }

  /** Whether `token` names this flow's current question. */
  owns(token: string): boolean {
    return this.token !== undefined && token === this.token;
  }

  /** Types the answer into pi's terminal; false when the token is not the current question's. */
  answer(token: string, value: string): boolean {
    if (!this.owns(token) || !isTerminalAnswer(value) || !this.child?.stdin) return false;
    if (!this.waiting) {
      // The URL is shown before pi asks for the pasted code: keep it for that question.
      this.queued = value;
      return true;
    }
    this.write(value);
    return true;
  }

  cancel(outcome: LoginOutcome = { type: "cancelled" }): void {
    this.cancelled ??= outcome;
    stop(this.child);
  }

  private write(value: string): void {
    this.waiting = false;
    this.token = undefined;
    this.output?.answered();
    this.child?.stdin?.write(`${value}\r`);
  }

  private async run(start: LoginStart): Promise<LoginOutcome> {
    const noOpen = await quietBrowserDir();
    const cwd = await mkdtemp(join(tmpdir(), "p2w-login-"));
    const cleanup = () => Promise.all([rm(noOpen, { recursive: true, force: true }), rm(cwd, { recursive: true, force: true })]);
    const output = new LoginOutput((step) => this.step(step, start.onStep));
    this.output = output;
    let child: ChildProcess;
    try {
      // The provider id is checked by the route and never starts with "-".
      child = start.spawn(["auth", "login", start.provider, ...(start.apiKey ? ["--api-key"] : [])], { cwd, env: { PATH: `${noOpen}${delimiter}${start.path}` } });
    } catch {
      await cleanup();
      return { type: "error", message: "pi could not be started" };
    }
    this.child = child;
    if (this.cancelled) stop(child);
    let idle: NodeJS.Timeout | undefined;
    const timeout = setTimeout(() => this.cancel({ type: "error", message: "The login took too long" }), start.timeoutMs);
    timeout.unref();
    const onData = (chunk: Buffer) => {
      output.push(chunk.toString("utf8"));
      clearTimeout(idle);
      idle = setTimeout(() => output.idle(), IDLE_MS);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.stdin?.on("error", () => {});
    const code = await new Promise<number | null>((resolve) => {
      child.on("error", () => resolve(null));
      child.on("close", (exitCode) => resolve(exitCode));
    });
    clearTimeout(idle);
    clearTimeout(timeout);
    this.token = undefined;
    await cleanup();
    if (this.cancelled) return this.cancelled;
    return output.outcome(code);
  }

  private step(step: LoginStep, onStep: (step: TokenStep) => void): void {
    if (step.type === "prompt" || step.type === "select") this.waiting = true;
    if (step.type === "prompt" && step.afterAuth && this.token) {
      // The paste question after the URL: the page already asks for it with the URL's token.
      if (this.queued !== undefined) {
        const value = this.queued;
        this.queued = undefined;
        this.write(value);
      }
      return;
    }
    if (step.type === "auth" || step.type === "prompt" || step.type === "select") {
      this.token = `${this.provider}-${randomUUID()}`;
      onStep({ ...step, token: this.token });
      return;
    }
    onStep(step);
  }
}

function stop(child: ChildProcess | undefined): void {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-(child.pid as number), name);
    } catch {
      child.kill(name);
    }
  };
  signal("SIGTERM");
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) signal("SIGKILL");
  }, KILL_AFTER_MS).unref();
}

/** The logins under way, at most one per provider and four in all. */
export class LoginFlows {
  private readonly flows = new Map<string, LoginFlow>();
  static readonly MAX = 4;

  /** Starts a login; one already running for the provider (another tab) is cancelled. Undefined when four others run. */
  start(start: LoginStart): LoginFlow | undefined {
    this.flows.get(start.provider)?.cancel();
    this.flows.delete(start.provider);
    if (this.flows.size >= LoginFlows.MAX) return undefined;
    const flow = LoginFlow.start(start);
    this.flows.set(start.provider, flow);
    void flow.done.finally(() => {
      if (this.flows.get(start.provider) === flow) this.flows.delete(start.provider);
    });
    return flow;
  }

  /** The flow whose current question `token` names. */
  byToken(token: string): LoginFlow | undefined {
    for (const flow of this.flows.values()) if (flow.owns(token)) return flow;
    return undefined;
  }

  cancelAll(): void {
    for (const flow of this.flows.values()) flow.cancel();
  }
}
