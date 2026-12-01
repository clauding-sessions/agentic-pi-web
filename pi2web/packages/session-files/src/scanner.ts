// The session list's rows, kept between listings: a listing rescans only files
// whose size or change time moved, and a file that only grew is read from
// where the last scan stopped (a running session appends on every message).
// Ported from Pi Web's lib/session-list-scanner.ts. The index is persisted in
// Pi2Web's own state directory (mode 0600: it holds first messages), never in
// pi's; a missing or broken index only means a full scan.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { HEADER_MAX_BYTES, listSessionFiles } from "./files.ts";
import { foldEntry, newTotals, readRelationMeta, type ScanTotals, type ScannedSession } from "./scan-rules.ts";

export type { ScannedSession } from "./scan-rules.ts";

interface ResumePoint {
  ino: number;
  /** Just past the last whole line parsed. */
  offset: number;
  headerEnd: number;
  /** Hash of the header line and the bytes before `offset`: an edit in place fails it. */
  check: string;
  hasFirstMessage: boolean;
  lastActivityTime?: number;
}

interface IndexEntry {
  fp: { size: number; mtimeMs: number };
  info: ScannedSession;
  resume?: ResumePoint;
}

/** Bump when foldEntry() counts differently: resumed totals would mix the rules. */
const INDEX_FORMAT_VERSION = 1;
const PERSIST_DELAY_MS = 5_000;
const SAMPLE_BYTES = 512;
const MAX_CONCURRENT_SCANS = 10;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseLine(line: string): Record<string, unknown> | null {
  if (!line.trim()) return null;
  try {
    const value = JSON.parse(line) as unknown;
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

const sampleCheck = (head: Buffer, tail: Buffer) => createHash("sha256").update(head).update(tail).digest("base64");

async function runPool<T>(items: T[], worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const item = items[next++];
      if (item !== undefined) await worker(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_SCANS, items.length) }, run));
}

export class SessionScanner {
  private readonly index = new Map<string, IndexEntry>();
  private loaded = false;
  private persistTimer: NodeJS.Timeout | undefined;
  /** The files the last listing saw, for the cheap membership check. */
  private known: Set<string> | undefined;
  private lastMembershipCheck = Number.NEGATIVE_INFINITY;
  private checking = false;
  private readonly indexPath: string | undefined;

  /** `indexPath`: where the index persists; none keeps it in memory only. */
  constructor(indexPath?: string) {
    this.indexPath = indexPath;
  }

  /** The rows of every session file in `dir`, newest activity first. `deferDetails`: changed files give header and stat only. */
  async list(dir: string, options: { deferDetails?: boolean } = {}): Promise<ScannedSession[]> {
    await this.load();
    const files = await listSessionFiles(dir);
    this.known = new Set(files);
    let changedAny = false;
    for (const path of [...this.index.keys()]) {
      if (!this.known.has(path)) {
        this.index.delete(path);
        changedAny = true;
      }
    }
    const rows: { info: ScannedSession; mtimeMs: number }[] = [];
    const deferred: { path: string; size: number; mtimeMs: number }[] = [];
    const changed: { path: string; size: number; mtimeMs: number; previous?: IndexEntry }[] = [];
    await runPool(files, async (path) => {
      let s;
      try {
        s = await stat(path);
      } catch {
        this.index.delete(path);
        return;
      }
      const cached = this.index.get(path);
      if (cached && cached.fp.size === s.size && cached.fp.mtimeMs === s.mtimeMs) rows.push({ info: cached.info, mtimeMs: s.mtimeMs });
      else if (options.deferDetails) deferred.push({ path, size: s.size, mtimeMs: s.mtimeMs });
      else {
        const grown = cached?.resume && s.size > cached.fp.size && s.size >= cached.resume.offset ? cached : undefined;
        changed.push({ path, size: s.size, mtimeMs: s.mtimeMs, ...(grown ? { previous: grown } : {}) });
      }
    });
    await runPool(deferred, async ({ path, mtimeMs }) => {
      const info = await headerOnly(path, mtimeMs);
      if (info) rows.push({ info, mtimeMs });
    });
    await runPool(changed, async ({ path, size, mtimeMs, previous }) => {
      const scanned = await scanFile(path, previous);
      changedAny = true;
      if (!scanned) {
        this.index.delete(path);
        return;
      }
      this.index.set(path, { fp: { size, mtimeMs }, ...scanned });
      rows.push({ info: scanned.info, mtimeMs });
    });
    if (changedAny) this.queuePersist();
    return rows
      .sort((a, b) => b.info.modified.getTime() - a.info.modified.getTime() || b.mtimeMs - a.mtimeMs || basename(b.info.path).localeCompare(basename(a.info.path)))
      .map((row) => row.info);
  }

  /** One file's row, read now (not from the index). */
  async scanOne(path: string): Promise<ScannedSession | null> {
    return (await scanFile(path))?.info ?? null;
  }

  /**
   * Whether files appeared or went since the last listing (another pi process
   * created or deleted a session). Directory reads only, at most once a second.
   */
  async membershipChanged(dir: string, now = Date.now()): Promise<boolean> {
    if (!this.known || this.checking || now - this.lastMembershipCheck < 1_000) return false;
    this.checking = true;
    this.lastMembershipCheck = now;
    try {
      const files = await listSessionFiles(dir);
      const known = this.known;
      if (known.size === files.length && files.every((f) => known.has(f))) return false;
      this.known = new Set(files);
      return true;
    } finally {
      this.checking = false;
    }
  }

  /** Writes a pending index now (tests, shutdown). */
  async flush(): Promise<void> {
    clearTimeout(this.persistTimer);
    this.persistTimer = undefined;
    if (!this.indexPath) return;
    const entries = Object.fromEntries([...this.index].map(([path, e]) => [path, { ...e, info: { ...e.info, created: e.info.created.toISOString(), modified: e.info.modified.toISOString() } }]));
    const tmp = `${this.indexPath}.${process.pid}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({ version: INDEX_FORMAT_VERSION, entries }), { mode: 0o600 });
      await rename(tmp, this.indexPath);
    } catch {
      // Best effort: the index in memory stays authoritative.
    }
  }

  private queuePersist(): void {
    if (!this.indexPath || this.persistTimer) return;
    this.persistTimer = setTimeout(() => void this.flush(), PERSIST_DELAY_MS);
    this.persistTimer.unref();
  }

  private async load(): Promise<void> {
    if (this.loaded || !this.indexPath) return;
    this.loaded = true;
    try {
      const parsed = JSON.parse(await readFile(this.indexPath, "utf8")) as unknown;
      if (!isRecord(parsed) || parsed.version !== INDEX_FORMAT_VERSION || !isRecord(parsed.entries)) return;
      for (const [path, value] of Object.entries(parsed.entries)) {
        const entry = readIndexEntry(path, value);
        if (entry) this.index.set(path, entry);
      }
    } catch {
      // No index, or a broken one: a full scan.
    }
  }
}

/** A persisted entry, checked field by field: the file is ours, but read as untrusted. */
function readIndexEntry(path: string, value: unknown): IndexEntry | undefined {
  if (!isRecord(value) || !isRecord(value.info) || !isRecord(value.fp)) return undefined;
  const { info, resume } = value;
  const { size, mtimeMs } = value.fp;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || typeof mtimeMs !== "number" || !Number.isFinite(mtimeMs)) return undefined;
  const { id, cwd, firstMessage, messageCount, name, parentSessionPath } = info;
  const created = new Date(String(info.created));
  const modified = new Date(String(info.modified));
  if (
    info.path !== path || typeof id !== "string" || typeof cwd !== "string" || typeof firstMessage !== "string" ||
    typeof messageCount !== "number" || !Number.isSafeInteger(messageCount) || messageCount < 0 ||
    (name !== undefined && typeof name !== "string") || (parentSessionPath !== undefined && typeof parentSessionPath !== "string") ||
    !Number.isFinite(created.getTime()) || !Number.isFinite(modified.getTime())
  ) return undefined;
  const meta = readRelationMeta(info.meta);
  return {
    fp: { size, mtimeMs },
    info: { path, id, cwd, firstMessage, messageCount, created, modified, ...(name ? { name } : {}), ...(parentSessionPath ? { parentSessionPath } : {}), ...(meta ? { meta } : {}) },
    ...(readResume(resume) ? { resume: readResume(resume) } : {}),
  };
}

function readResume(value: unknown): ResumePoint | undefined {
  if (!isRecord(value)) return undefined;
  const { ino, offset, headerEnd, check, hasFirstMessage, lastActivityTime } = value;
  if (
    typeof ino !== "number" || !(ino > 0) || typeof headerEnd !== "number" || !Number.isSafeInteger(headerEnd) || headerEnd <= 0 ||
    typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < headerEnd || typeof check !== "string" ||
    typeof hasFirstMessage !== "boolean" || (lastActivityTime !== undefined && (typeof lastActivityTime !== "number" || !Number.isFinite(lastActivityTime)))
  ) return undefined;
  return { ino, offset, headerEnd, check, hasFirstMessage, ...(lastActivityTime !== undefined ? { lastActivityTime } : {}) };
}

/** A row from the header alone (first paint); a later full listing fills in the rest. */
async function headerOnly(path: string, mtimeMs: number): Promise<ScannedSession | null> {
  let file;
  try {
    file = await open(path, "r");
    const buffer = Buffer.alloc(HEADER_MAX_BYTES);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const end = buffer.subarray(0, bytesRead).indexOf(0x0a);
    const header = parseLine(buffer.subarray(0, end === -1 ? bytesRead : end).toString("utf8"));
    if (!header || header.type !== "session" || typeof header.id !== "string" || typeof header.cwd !== "string" || typeof header.timestamp !== "string") return null;
    const created = new Date(header.timestamp);
    if (!Number.isFinite(created.getTime())) return null;
    return {
      path,
      id: header.id,
      cwd: header.cwd,
      created,
      modified: new Date(mtimeMs),
      messageCount: 0,
      firstMessage: "",
      ...(typeof header.parentSession === "string" ? { parentSessionPath: header.parentSession } : {}),
      detailsPending: true,
    };
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}

/** The header line and the sample before the resume point, if they still hash the same. */
async function resumeSample(path: string, resume: ResumePoint): Promise<{ head: Buffer; tail: Buffer } | null> {
  const file = await open(path, "r");
  try {
    const tailStart = Math.max(0, resume.offset - SAMPLE_BYTES);
    const head = Buffer.alloc(resume.headerEnd);
    const tail = Buffer.alloc(resume.offset - tailStart);
    const h = await file.read(head, 0, head.length, 0);
    const t = await file.read(tail, 0, tail.length, tailStart);
    if (h.bytesRead !== head.length || t.bytesRead !== tail.length) return null;
    return sampleCheck(head, tail) === resume.check ? { head, tail } : null;
  } finally {
    await file.close();
  }
}

/** A file's row: from where `previous` stopped when only appended to since, else from the start. */
async function scanFile(path: string, previous?: IndexEntry): Promise<Omit<IndexEntry, "fp"> | null> {
  try {
    const stats = await stat(path);
    const resumed = previous?.resume && previous.resume.ino === stats.ino ? await resumeSample(path, previous.resume) : null;
    let header: { id: string; cwd: string; created: Date; time: number; parentSessionPath?: string } | undefined;
    let head: Buffer | undefined;
    let headerEnd = 0;
    let start = 0;
    let totals: ScanTotals = newTotals();
    let sampleParts: Buffer[] = [];
    if (previous?.resume && resumed) {
      const { info, resume } = previous;
      header = { id: info.id, cwd: info.cwd, created: info.created, time: info.created.getTime(), ...(info.parentSessionPath ? { parentSessionPath: info.parentSessionPath } : {}) };
      head = resumed.head;
      headerEnd = resume.headerEnd;
      start = resume.offset;
      sampleParts = [resumed.tail];
      totals = { ...newTotals(), name: info.name, meta: info.meta, messageCount: info.messageCount, firstMessage: resume.hasFirstMessage ? info.firstMessage : "", lastActivityTime: resume.lastActivityTime };
    }
    let offset = start;
    let pending: Buffer[] = [];
    let ok = true;
    /** An entry parsed from the unterminated rest: then no resume point is kept. */
    let restCounted = false;
    const onLine = (bytes: Buffer, end: number | null) => {
      // A lone \r ends a line too, as Node 22's readline read them.
      for (const line of bytes.toString("utf8").split("\r")) {
        const entry = parseLine(line);
        if (!entry) continue;
        if (end === null) restCounted = true;
        if (!header) {
          if (entry.type !== "session" || typeof entry.id !== "string") {
            ok = false;
            return;
          }
          header = {
            id: entry.id,
            cwd: typeof entry.cwd === "string" ? entry.cwd : "",
            created: new Date(String(entry.timestamp)),
            time: typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN,
            ...(typeof entry.parentSession === "string" ? { parentSessionPath: entry.parentSession } : {}),
          };
          if (end !== null && end === bytes.length + 1 && typeof entry.timestamp === "string") {
            head = Buffer.concat([bytes, Buffer.from("\n")]);
            headerEnd = end;
          }
          continue;
        }
        foldEntry(totals, entry);
      }
    };
    for await (const chunk of createReadStream(path, { start }) as AsyncIterable<Buffer>) {
      let lineStart = 0;
      for (let nl = chunk.indexOf(0x0a); nl !== -1 && ok; nl = chunk.indexOf(0x0a, lineStart)) {
        const bytes = Buffer.concat([...pending, chunk.subarray(lineStart, nl)]);
        pending = [];
        offset += bytes.length + 1;
        onLine(bytes, offset);
        sampleParts.push(bytes, Buffer.from("\n"));
        lineStart = nl + 1;
      }
      if (!ok) return null;
      if (lineStart < chunk.length) pending.push(Buffer.from(chunk.subarray(lineStart)));
      const joined = Buffer.concat(sampleParts);
      sampleParts = [joined.subarray(Math.max(0, joined.length - SAMPLE_BYTES))];
    }
    // An unterminated last line counts now, but then no resume point is kept.
    const rest = Buffer.concat(pending);
    if (rest.length > 0) onLine(rest, null);
    if (!ok || !header) return null;
    const h: { id: string; cwd: string; created: Date; time: number; parentSessionPath?: string } = header;
    const modified =
      typeof totals.lastActivityTime === "number" && totals.lastActivityTime > 0 ? new Date(totals.lastActivityTime) : !Number.isNaN(h.time) ? new Date(h.time) : stats.mtime;
    const info: ScannedSession = {
      path,
      id: h.id,
      cwd: h.cwd,
      created: h.created,
      modified,
      messageCount: totals.messageCount,
      firstMessage: totals.firstMessage || "(no messages)",
      ...(totals.name ? { name: totals.name } : {}),
      ...(h.parentSessionPath ? { parentSessionPath: h.parentSessionPath } : {}),
      ...(totals.meta ? { meta: totals.meta } : {}),
    };
    const sample = Buffer.concat(sampleParts);
    return {
      info,
      ...(head && headerEnd > 0 && !restCounted && stats.ino > 0
        ? {
            resume: {
              ino: stats.ino,
              offset,
              headerEnd,
              check: sampleCheck(head, sample.subarray(Math.max(0, sample.length - SAMPLE_BYTES))),
              hasFirstMessage: totals.firstMessage !== "",
              ...(totals.lastActivityTime !== undefined ? { lastActivityTime: totals.lastActivityTime } : {}),
            },
          }
        : {}),
    };
  } catch {
    return null;
  }
}
