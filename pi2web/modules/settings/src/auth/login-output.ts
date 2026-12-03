// Reads what `pi auth login` writes to its terminal (pi's cli/auth-login.js)
// and turns it into the events Pi Web's login panel knows. pi has no machine
// output for its login yet (docs/proposals/cli-auth-json.md), so this follows
// pi's fixed English lines; a line it does not know is shown as progress.
// The integration test runs it against the real pi.

export type LoginEvent =
  | { type: "auth"; url: string; instructions: string | null }
  | { type: "device_code"; userCode: string; verificationUri: string }
  | { type: "select"; message: string; options: { id: string; label: string }[] }
  | { type: "prompt"; message: string; placeholder: string | null }
  | { type: "progress"; message: string }
  /** pi stored the credential ("Logged in to …", "Saved API key for …"). */
  | { type: "saved" }
  | { type: "failed"; message: string }
  | { type: "cancelled" };

// CSI and OSC sequences (pi's question prompt moves the cursor), then any stray escape.
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b./g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;
const MAX_LINE = 4096;

export class LoginOutput {
  private partial = "";
  private auth: { url?: string; instructions: string[] } | undefined;
  private options: { id: string; label: string }[] = [];
  private selectMessage = "";
  private lastLine = "";
  /** The unfinished line was shown as a prompt; the line it becomes once answered is not news. */
  private promptShown = false;

  /** Terminal output as it arrives; events for each finished line. */
  push(chunk: string): LoginEvent[] {
    const text = (this.partial + chunk.replace(ESCAPES, "").replaceAll("\r", "")).replace(CONTROL, "");
    const lines = text.split("\n");
    this.partial = (lines.pop() ?? "").slice(-MAX_LINE);
    const events: LoginEvent[] = [];
    for (const line of lines) events.push(...this.line(line.trimEnd().slice(0, MAX_LINE)));
    return events;
  }

  /** The terminal went quiet: a pending sign-in URL is complete, and an unfinished line ending in ": " is pi waiting for an answer. */
  idle(): LoginEvent[] {
    const events = this.flushAuth();
    const waiting = this.partial.trim();
    if (this.promptShown || !waiting.endsWith(":")) return events;
    this.promptShown = true;
    if (/^Select 1-\d+:$/.test(waiting)) {
      events.push({ type: "select", message: this.selectMessage, options: this.options });
    } else {
      const match = /^(.*?)(?: \(([^()]*)\))?:$/.exec(waiting);
      events.push({ type: "prompt", message: match?.[1] ?? waiting, placeholder: match?.[2] ?? null });
    }
    return events;
  }

  private line(line: string): LoginEvent[] {
    if (this.promptShown) {
      // The prompt with its answer (pi ends a hidden one with a line break of its own).
      this.promptShown = false;
      return [];
    }
    const text = line.trim();
    if (!text) return [];
    if (this.auth && this.auth.url === undefined) {
      this.auth.url = text;
      return [];
    }
    let match: RegExpExecArray | null;
    if (text === "Open this URL to sign in:") {
      const events = this.flushAuth();
      this.auth = { instructions: [] };
      return events;
    }
    // Hints for pi's own command line ("run pi auth login … --no-browser").
    // pi's lists after "Unknown provider" name what its command line knows.
    if (/^To use ".*" instead, run /.test(text) || /^(Other sign-in methods|Providers|Stored credentials): /.test(text) || /^Enter a number from 1 to \d+\.$/.test(text)) return [];
    // selectInTerminal: the message, then "  1. label - description" per option, then "Select 1-n: ".
    if ((match = /^ {2}(\d+)\. (.+)$/.exec(line))) {
      if (match[1] === "1") {
        this.options = [];
        this.selectMessage = this.lastLine;
      }
      this.options.push({ id: match[1] ?? "", label: match[2] ?? "" });
      return [];
    }
    const events = this.flushAuthUnless(text);
    this.lastLine = text;
    if ((match = /^Open (\S+) and enter code: (\S+)$/.exec(text))) {
      events.push({ type: "device_code", verificationUri: match[1] ?? "", userCode: match[2] ?? "" });
    } else if (/^Logged in to .+\. Credentials saved to /.test(text) || /^Saved API key for .+\. Credentials saved to /.test(text)) {
      events.push({ type: "saved" });
    } else if (text === "Login cancelled.") {
      events.push({ type: "cancelled" });
    } else if ((match = /^Failed to log in to .+?: (.+)$/.exec(text))) {
      events.push({ type: "failed", message: match[1] ?? text });
    } else if (/^Unknown provider "|requires an interactive terminal|has no API key login|is configured outside |^Usage: /.test(text)) {
      events.push({ type: "failed", message: text });
    } else if (!this.auth) {
      events.push({ type: "progress", message: text });
    }
    return events;
  }

  /** Lines right after the URL are its instructions; anything pi reports as an event ends them. */
  private flushAuthUnless(text: string): LoginEvent[] {
    if (!this.auth) return [];
    if (!/^(Open \S+ and enter code: |Logged in to |Saved API key for |Failed to log in |Login cancelled\.)/.test(text)) {
      this.auth.instructions.push(text);
      return [];
    }
    return this.flushAuth();
  }

  private flushAuth(): LoginEvent[] {
    const auth = this.auth;
    this.auth = undefined;
    if (!auth?.url) return [];
    return [{ type: "auth", url: auth.url, instructions: auth.instructions.join("\n") || null }];
  }
}
