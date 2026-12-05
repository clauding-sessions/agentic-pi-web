// How a service refuses: a kind and a short message meant for the user, never
// an HTTP status. The server's error handler turns the kind into one
// (docs/architecture.md: only controllers speak HTTP).

/**
 * `failed`: a known failure whose message is safe to show (a program that would not start).
 * `upstream`: another machine or program this one asked failed (a remote PC, npm); `timeout`: it did not answer in time.
 * `unprocessable`: well-formed, but the stored data it needs cannot be used (a broken models.json).
 */
export type ServiceErrorKind = "invalid" | "forbidden" | "not_found" | "conflict" | "unprocessable" | "too_large" | "too_many" | "unsupported" | "unavailable" | "upstream" | "timeout" | "failed";

export class ServiceError extends Error {
  override name = "ServiceError";
  readonly kind: ServiceErrorKind;
  /** Extra fields of the answer the page reads (`code`, `cwdMissing`, …). */
  readonly details: Readonly<Record<string, unknown>>;
  constructor(kind: ServiceErrorKind, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.kind = kind;
    this.details = details;
  }
}

type Status = 400 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 500 | 502 | 503 | 504;

const STATUS: Record<ServiceErrorKind, Status> = {
  invalid: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unprocessable: 422,
  too_large: 413,
  too_many: 429,
  unsupported: 415,
  unavailable: 503,
  upstream: 502,
  timeout: 504,
  failed: 500,
};

export function serviceErrorStatus(error: ServiceError): Status {
  return STATUS[error.kind];
}
