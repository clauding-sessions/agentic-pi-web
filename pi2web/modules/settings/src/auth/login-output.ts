// Reads what `pi auth login` prints in its pseudo-terminal (pi 1.7's
// cli/auth-login.js) and turns it into the steps Settings › Models shows:
// the sign-in URL, a device code, a question, a choice, progress. pi offers
// no machine-readable login yet (docs/proposals/cli-auth-json.md), so this
// follows its wording; anything it does not recognize becomes progress text.

export type LoginStep =
  | { type: "auth"; url: string; instructions: string | null }
  | { type: "device_code"; verificationUri: string; userCode: string }
  /** A question; `afterAuth` when it is the one that takes the pasted code or redirect URL. */
  | { type: "prompt"; message: string; placeholder: string | null; afterAuth: boolean }
  | { type: "select"; message: string; options: { id: string; label: string }[] }
  | { type: "progress"; message: string };

export type LoginOutcome =
  | { type: "success" }
  | { type: "cancelled" }
  | { type: "error"; message: string; unknownProvider?: true };

const MAX_TEXT = 500;
const MAX_BUFFER = 64 * 1024;
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b./g;
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f]/g;
const OPTION = /^ {2}(\d+)\. (.+)$/;
const SUCCESS = /^(?:Logged in to .+|Saved API key for .+)\. Credentials saved to |^Logged in to .+, but local model state could not be synchronized: /;
const HINT = /^To use ".*" instead, run |^Other sign-in methods: /;

const clip = (text: string) => text.slice(0, MAX_TEXT);

function webUrl(text: string): string | undefined {
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
}

export class LoginOutput {
  private tail = "";
  private skipEcho = false;
  private expectUrl = false;
  private pendingAuth: { url: string; instructions: string | null } | undefined;
  /** The last plain line, held back: it is a choice's title if options follow. */
  private heldLine: string | undefined;
  private options: { id: string; label: string }[] = [];
  private lastWasAuth = false;
  private succeeded = false;
  private failure: LoginOutcome | undefined;
  private readonly emit: (step: LoginStep) => void;

  constructor(emit: (step: LoginStep) => void) {
    this.emit = emit;
  }

  /** Terminal output as it arrives. */
  push(chunk: string): void {
    let text = (this.tail + chunk.replace(ESCAPES, "").replaceAll("\r", "")).replace(CONTROLS, "");
    if (this.skipEcho) {
      // An answer comes back as the terminal's echo (or a bare newline after a secret).
      const end = text.indexOf("\n");
      if (end === -1) {
        this.tail = "";
        return;
      }
      text = text.slice(end + 1);
      this.skipEcho = false;
    }
    const lines = text.split("\n");
    this.tail = (lines.pop() ?? "").slice(-MAX_BUFFER);
    for (const line of lines) this.line(line);
  }

  /** Output paused: a line without its newline is pi waiting for an answer. */
  idle(): void {
    const tail = this.tail;
    if (!/: $/.test(tail)) {
      if (this.options.length === 0) this.flushHeld();
      this.flushAuth();
      return;
    }
    this.tail = "";
    const select = /^Select 1-(\d+): $/.exec(tail);
    if (select && this.options.length === Number(select[1])) {
      const message = this.heldLine ?? "";
      this.heldLine = undefined;
      this.flushAuth();
      this.emit({ type: "select", message: clip(message), options: this.options });
      this.options = [];
      this.lastWasAuth = false;
      return;
    }
    this.flushHeld();
    const afterAuth = this.pendingAuth !== undefined || this.lastWasAuth;
    this.flushAuth();
    const parts = /^(.*) \(([^()]*)\): $/s.exec(tail);
    const message = parts?.[1] ?? tail.slice(0, -2);
    this.emit({ type: "prompt", message: clip(message.trim()), placeholder: parts?.[2] ? clip(parts[2]) : null, afterAuth });
    this.lastWasAuth = false;
  }

  /** An answer was written: its echo is not output. */
  answered(): void {
    this.skipEcho = true;
  }

  /** How the login ended, from what pi printed and its exit code. */
  outcome(code: number | null): LoginOutcome {
    if (this.tail.trim()) this.line(this.tail);
    this.tail = "";
    if (this.failure) return this.failure;
    // pi saved the credential once it says so; what follows (the catalog refresh) cannot undo that.
    if (this.succeeded) return { type: "success" };
    return { type: "error", message: code === null ? "pi was stopped" : "pi could not finish the login" };
  }

  private line(raw: string): void {
    const line = raw.trimEnd();
    if (!line.trim()) return;
    if (this.expectUrl) {
      this.expectUrl = false;
      const url = webUrl(line.trim());
      if (url) {
        this.flushHeld();
        this.pendingAuth = { url, instructions: null };
        return;
      }
    }
    const option = OPTION.exec(line);
    if (option && option[1] === String(this.options.length + 1)) {
      this.options.push({ id: option[1], label: clip(option[2] ?? "") });
      return;
    }
    if (line === "Open this URL to sign in:") {
      this.expectUrl = true;
      return;
    }
    const device = /^Open (\S+) and enter code: (\S+)$/.exec(line);
    const deviceUrl = device && webUrl(device[1] ?? "");
    if (device && deviceUrl) {
      this.flushHeld();
      this.emit({ type: "device_code", verificationUri: deviceUrl, userCode: clip(device[2] ?? "") });
      this.lastWasAuth = false;
      return;
    }
    if (SUCCESS.test(line)) {
      this.succeeded = true;
      return;
    }
    const failed = /^Failed to log in to [^:]+: (.*)$/.exec(line);
    if (failed) return this.fail({ type: "error", message: clip(failed[1] ?? "") });
    if (line === "Login cancelled.") return this.fail({ type: "cancelled" });
    if (/^Unknown provider "/.test(line)) return this.fail({ type: "error", message: "pi does not know this provider", unknownProvider: true });
    if (/has no API key login|is configured outside|requires an interactive terminal/.test(line)) return this.fail({ type: "error", message: clip(line) });
    // Said once the login is saved (the catalog refresh), or the wait itself: not steps.
    if (this.succeeded || this.failure || HINT.test(line) || /^Enter a number from 1 to \d+\.$/.test(line) || line === "Waiting for authentication...") return;
    if (this.pendingAuth) {
      this.pendingAuth.instructions ??= clip(line);
      return;
    }
    this.flushHeld();
    this.heldLine = line;
  }

  private fail(outcome: LoginOutcome): void {
    this.failure ??= outcome;
  }

  private flushHeld(): void {
    if (this.heldLine !== undefined) {
      this.emit({ type: "progress", message: clip(this.heldLine) });
      this.lastWasAuth = false;
    }
    this.heldLine = undefined;
    this.options = [];
  }

  private flushAuth(): void {
    if (!this.pendingAuth) return;
    this.emit({ type: "auth", ...this.pendingAuth });
    this.pendingAuth = undefined;
    this.lastWasAuth = true;
  }
}
