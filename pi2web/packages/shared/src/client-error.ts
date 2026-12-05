// A refusal whose message is meant for the user: short, without paths or
// stack (S11). The server answers it with its status (packages/server app.ts);
// packages throw it so a route need not translate their refusals.

export class ClientError extends Error {
  override name = "ClientError";
  readonly status: 400 | 403 | 404 | 409 | 413 | 415 | 416 | 500;
  constructor(status: ClientError["status"], message: string) {
    super(message);
    this.status = status;
  }
}
