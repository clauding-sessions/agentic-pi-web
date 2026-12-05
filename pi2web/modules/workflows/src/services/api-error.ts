// How the workflow services refuse: a short message for the user and a code
// the editor branches on (`{ error, code, details? }`, Pi Web's
// lib/workflows/api.ts). The controllers turn the code into a status.

export class ApiError extends Error {
  override name = "ApiError";
  readonly code: string;
  readonly details: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
