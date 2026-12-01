/**
 * A refusal with an HTTP status and a short text that is safe to show: never
 * a path of the server's beyond what the client named, never errno text.
 */
export class FileError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 413 | 415 | 416 | 500 | 503;

  constructor(status: FileError["status"], message: string) {
    super(message);
    this.name = "FileError";
    this.status = status;
  }
}

/** The errno code of a Node error, if any. */
export function errnoCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}
