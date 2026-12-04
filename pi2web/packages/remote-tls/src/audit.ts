// The audit log on either side (orchestrator and runner): one JSON line per
// event, in a `0600` file. It records who paired, what was refused and why,
// and every revocation and renewal; never a key, a code or a certificate body.
// When the file passes its size it moves to `<file>.1`, so the log keeps
// between one and two sizes of history.
import { appendFileSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { ensurePrivateDir, readPrivateFile, writePrivateFile } from "./private-files.ts";

export type AuditFields = Record<string, string | number | boolean | null>;

export interface AuditEntry extends AuditFields {
  at: string;
  event: string;
}

export const AUDIT_MAX_BYTES = 2 * 1024 * 1024;

export class AuditLog {
  private readonly path: string;
  private readonly maxBytes: number;
  private readonly now: () => Date;

  constructor(path: string, options: { maxBytes?: number; now?: () => Date } = {}) {
    this.path = path;
    this.maxBytes = options.maxBytes ?? AUDIT_MAX_BYTES;
    this.now = options.now ?? (() => new Date());
  }

  record(event: string, fields: AuditFields = {}): void {
    const line = `${JSON.stringify({ at: this.now().toISOString(), event, ...fields })}\n`;
    ensurePrivateDir(dirname(this.path));
    if (readPrivateFile(this.path) === undefined) writePrivateFile(this.path, "");
    if (statSync(this.path).size + Buffer.byteLength(line) > this.maxBytes) {
      renameSync(this.path, `${this.path}.1`);
      writePrivateFile(this.path, "");
    }
    appendFileSync(this.path, line, { mode: 0o600 });
  }

  /** The newest entries first, at most `limit`. */
  read(limit = 200): AuditEntry[] {
    const lines: string[] = [];
    for (const path of [this.path, `${this.path}.1`]) {
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        continue;
      }
      lines.push(...text.split("\n").filter(Boolean).reverse());
      if (lines.length >= limit) break;
    }
    return lines.slice(0, limit).flatMap((line) => {
      try {
        return [JSON.parse(line) as AuditEntry];
      } catch {
        return [];
      }
    });
  }
}
