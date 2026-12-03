// Reads what `pi auth login` prints in its terminal (pi's cli/auth-login.ts)
// as the events Settings › Models shows. pi has no machine-readable login yet
// (docs/proposals/cli-auth-json.md), so this follows its text: an URL after
// "Open this URL to sign in:", "Open <uri> and enter code: <code>", numbered
// choices before "Select 1-N: ", and a question as a line that ends in ": "
// with nothing after it. Text waits until the output pauses, so a question is
// known to be complete before it is shown.

export type LoginEvent =
  | { type: "auth"; url: string; instructions: string | null }
  | { type: "device_code"; userCode: string; verificationUri: string }
  /** `afterAuth`: the question that takes the pasted code or redirect address for the URL just shown. */
  | { type: "prompt"; message: string; placeholder: string | null; afterAuth: boolean }
  | { type: "select"; message: string; options: { id: string; label: string }[] }
  | { type: "progress"; message: string }
  /** pi said it stored the credential. */
  | { type: "saved" };

const MAX_LINE = 4_096;
const MAX_BUFFER = 64 * 1024;
// CSI and OSC sequences, then any other control character but LF.
// eslint-disable-next-line no-control-regex -- terminal escapes are what is matched
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
// eslint-disable-next-line no-control-regex -- control characters are what is removed
const CONTROL = /[\x00-\x09\x0b-\x1f\x7f]/g;

export class LoginOutput {
  private readonly emit: (event: LoginEvent) => void;
  private readonly quietMs: number;
  private rest = "";
  private lines: string[] = [];
  private expectUrl = false;
  private pendingAuth: string | undefined;
  /** An URL was shown and no question since: the next question takes the pasted code. */
  private authOpen = false;
  private echo: string | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(emit: (event: LoginEvent) => void, quietMs = 200) {
    this.emit = emit;
    this.quietMs = quietMs;
  }

  push(text: string): void {
    const clean = text.replace(ESCAPES, "").replace(/\r\n?/g, "\n").replace(CONTROL, "");
    this.rest = (this.rest + clean).slice(-MAX_BUFFER);
    let end: number;
    while ((end = this.rest.indexOf("\n")) !== -1) {
      this.line(this.rest.slice(0, end).slice(0, MAX_LINE));
      this.rest = this.rest.slice(end + 1);
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.quietMs);
  }

  /** The answer just typed: pi's terminal echoes it on the next line, which is not news. */
  answered(text: string): void {
    this.echo = text.trim();
  }

  /** pi ended: whatever is left is shown. */
  end(): void {
    clearTimeout(this.timer);
    this.flush();
    if (this.rest.trim()) this.line(this.rest);
    this.rest = "";
    this.flush();
  }

  private line(raw: string): void {
    const line = raw.trimEnd();
    if (this.echo !== undefined && line.trim() === this.echo) {
      this.echo = undefined;
      return;
    }
    this.echo = undefined;
    if (!line.trim()) return;
    if (this.expectUrl) {
      this.expectUrl = false;
      this.pendingAuth = line.trim();
      return;
    }
    if (line === "Open this URL to sign in:") {
      this.flushLines();
      this.expectUrl = true;
      return;
    }
    const device = /^Open (\S+) and enter code: (\S+)$/.exec(line);
    if (device) {
      this.flushLines();
      this.emit({ type: "device_code", verificationUri: device[1] ?? "", userCode: device[2] ?? "" });
      return;
    }
    // The CLI's hints to run itself again with other flags mean nothing in the browser.
    if (/^To use ".*" instead, run /.test(line) || /^Other sign-in methods: /.test(line)) return;
    if (/^(Logged in to |Saved API key for )/.test(line)) {
      this.flushLines();
      this.emit({ type: "saved" });
      return;
    }
    this.lines.push(line);
  }

  private flush(): void {
    const fragment = this.rest;
    const select = /^Select 1-(\d+): $/.exec(fragment);
    if (select) {
      this.rest = "";
      const options: { id: string; label: string }[] = [];
      for (let last = this.lines.at(-1); last !== undefined; last = this.lines.at(-1)) {
        const option = /^ {2}(\d+)\. (.+)$/.exec(last);
        if (!option?.[1] || !option[2]) break;
        options.unshift({ id: option[1], label: option[2] });
        this.lines.pop();
      }
      const message = this.lines.pop() ?? "";
      this.authOpen = false;
      this.flushLines();
      this.emit({ type: "select", message, options });
      return;
    }
    if (fragment.endsWith(": ") && fragment.trim().length > 1) {
      this.rest = "";
      this.flushAuth();
      const afterAuth = this.authOpen;
      this.authOpen = false;
      this.flushLines();
      const placed = /^(.*?) \(([^()]*)\): $/.exec(fragment);
      this.emit({ type: "prompt", message: (placed?.[1] ?? fragment.slice(0, -2)).trim(), placeholder: placed?.[2] ?? null, afterAuth });
      return;
    }
    this.flushAuth();
    this.flushLines();
  }

  private flushAuth(): void {
    if (this.pendingAuth === undefined) return;
    const url = this.pendingAuth;
    this.pendingAuth = undefined;
    const instructions = this.lines.join("\n") || null;
    this.lines = [];
    this.authOpen = true;
    this.emit({ type: "auth", url, instructions });
  }

  private flushLines(): void {
    if (this.pendingAuth !== undefined) return;
    for (const message of this.lines) this.emit({ type: "progress", message });
    this.lines = [];
  }
}

/** A typed answer as one terminal line: no control characters (no Enter, Ctrl+C or escape) inside, bounded. */
export function terminalAnswer(text: string): string | undefined {
  const value = text.trim();
  // eslint-disable-next-line no-control-regex -- control characters are what is refused
  if (!value || value.length > 4_096 || /[\x00-\x1f\x7f]/.test(value)) return undefined;
  return value;
}
