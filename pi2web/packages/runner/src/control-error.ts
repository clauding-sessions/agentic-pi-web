// A refusal the runner answers a control request with: a code from the
// protocol and a short text meant for the orchestrator's user.
import type { ErrorCode } from "@pi2web/remote-protocol";

export class RequestError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
