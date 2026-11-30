export class RpcCommandError extends Error {
  readonly command: string;
  constructor(command: string, message: string) {
    super(message);
    this.name = "RpcCommandError";
    this.command = command;
  }
}

export class RpcTimeoutError extends Error {
  readonly command: string;
  constructor(command: string, timeoutMs: number) {
    super(`pi did not answer ${command} within ${timeoutMs} ms`);
    this.name = "RpcTimeoutError";
    this.command = command;
  }
}

export interface ExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Set when the process could not be started at all (e.g. ENOENT). */
  spawnError?: Error;
}

export class RpcExitError extends Error {
  readonly exit: ExitInfo;
  constructor(exit: ExitInfo) {
    super(
      exit.spawnError
        ? `pi could not be started: ${exit.spawnError.message}`
        : `pi exited (${exit.signal ?? `code ${exit.code}`})`,
    );
    this.name = "RpcExitError";
    this.exit = exit;
  }
}
