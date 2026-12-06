// A session's HTML export (GET /api/sessions/:id/export, `?inline=1` to view
// it): pi writes it (`pi --export <file> <output>`, the exporter of its own
// /export) into a private temporary folder; Pi2Web only hands it on. The page
// is pi's, with pi's scripts and the transcript's text, so it is served as a
// sandboxed document (S3, PLAN §8 E17): its scripts run, but in an opaque
// origin with no cookies, storage or same-origin requests, and nothing may
// frame it. Beyond the task's header, it may load nothing from the network.
// A remote PC's session (T12.4/6) is exported here the same way, from the
// file as its PC has it (read over the device's link into the temporary
// folder): pi only renders it, nothing of it runs.
import { mkdtemp, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { ServiceError, type ServerContext } from "@pi2web/server";
import { findSessionFile, sessionsDir } from "@pi2web/session-files";
import { parseRemoteSessionId } from "@pi2web/shared/remote-ids";

/**
 * The export's own policy. `sandbox allow-scripts allow-popups` and
 * `frame-ancestors 'none'` are S3; the rest keeps a script in it (pi's, or one
 * a transcript smuggled past pi's renderer) from sending the transcript
 * anywhere: everything it shows is inline or a `data:` URL.
 */
export const EXPORT_CSP = [
  "sandbox allow-scripts allow-popups",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const EXPORT_TIMEOUT_MS = 120_000;
/** Exports at once: each is a pi process reading a whole session file. */
const MAX_CONCURRENT = 4;
/** pi's export of a session pi2web can list stays far below this; a larger file is not sent. */
const MAX_EXPORT_BYTES = 1024 * 1024 * 1024;

export interface SessionExport {
  /** The file name the browser saves it under. */
  name: string;
  size: number;
  body: ReadableStream<Uint8Array>;
}

export class SessionExportService {
  readonly #ctx: ServerContext;
  #active = 0;

  constructor(ctx: ServerContext) {
    this.#ctx = ctx;
  }

  /** The path comes from pi's session directory by the checked header, never from the client. */
  async #localSource(id: string): Promise<ExportSource> {
    const file = await findSessionFile(await sessionsDir(this.#ctx.config), id);
    if (file) return { name: basename(file.path, ".jsonl"), path: file.path };
    // pi writes a session with its first reply.
    if (this.#ctx.processes.get(id)) throw new ServiceError("conflict", "Nothing to export yet: the session has not been saved");
    throw new ServiceError("not_found", "Session not found");
  }

  /** The file as the session's PC has it; undefined there (out of reach, not yet written) is not found here. */
  async #remoteSource(id: string): Promise<ExportSource> {
    const content = await this.#ctx.remote?.readSessionFile(id);
    if (!content) throw new ServiceError("not_found", "The session's remote PC did not send it. Is the PC connected?");
    return { name: parseRemoteSessionId(id)?.sessionId ?? "remote", content };
  }

  /** pi's HTML export of the session, as a stream that closes its file when read. */
  async export(id: string): Promise<SessionExport> {
    const ctx = this.#ctx;
    const source = ctx.remote?.ownsSession(id) ? await this.#remoteSource(id) : await this.#localSource(id);
    if (this.#active >= MAX_CONCURRENT) throw new ServiceError("unavailable", "Too many exports at once. Try again in a moment.");

    this.#active++;
    // Per request and private (0700): no other local user can read or swap the output.
    const dir = await mkdtemp(join(tmpdir(), "pi2web-export-"));
    let handle: FileHandle | undefined;
    try {
      const output = join(dir, "session.html");
      let input = source.path;
      if (input === undefined) {
        input = join(dir, "session.jsonl");
        await writeFile(input, source.content ?? "", { mode: 0o600, flag: "wx" });
      }
      try {
        // The temporary folder is pi's working directory: no project's settings come into play.
        await ctx.processes.exportHtml(input, output, { cwd: dir, timeoutMs: EXPORT_TIMEOUT_MS });
      } catch (error) {
        ctx.log.warn(`Export of session ${id} failed: ${error instanceof Error ? error.message : "unknown error"}.`);
        throw exportFailed();
      }
      handle = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => {
        throw exportFailed();
      });
      const info = await handle.stat();
      if (!info.isFile()) throw exportFailed();
      if (info.size > MAX_EXPORT_BYTES) throw new ServiceError("too_large", "The export is too large to send");
      // The open handle keeps the file readable after its folder is gone.
      await rm(dir, { recursive: true, force: true });
      const body = Readable.toWeb(handle.createReadStream()) as ReadableStream<Uint8Array>;
      handle = undefined;
      return { name: `pi-session-${source.name}.html`, size: info.size, body };
    } finally {
      this.#active--;
      await handle?.close();
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/** A local session's file, or a remote one's content; `name` goes into the saved file's name. */
interface ExportSource {
  name: string;
  path?: string;
  content?: string;
}

function exportFailed(): ServiceError {
  return new ServiceError("failed", "pi could not export the session");
}
