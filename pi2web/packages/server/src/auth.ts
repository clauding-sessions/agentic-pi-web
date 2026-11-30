// Who may use the UI: the holder of the one credential (access token or
// password). Browsers keep a signed session cookie; API clients send Basic
// auth with user "pi". Cookies are signed with the server key and bound to the
// current credential, so changing the password or rotating the key logs
// everyone out.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "p2w_session";
export const SESSION_MAX_AGE_S = 60 * 60 * 24 * 30;
export const BASIC_USERNAME = "pi";

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest();
/** Compares digests, so neither length nor content leaks through timing. */
const secretsEqual = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

export class Authenticator {
  readonly enabled: boolean;
  private readonly credential: string;
  private readonly binding: string;
  private readonly serverKey: Buffer;

  /** `credential` undefined means authentication is off (loopback opt-out only). */
  constructor(credential: string | undefined, serverKey: Buffer) {
    this.enabled = credential !== undefined;
    this.credential = credential ?? "";
    this.binding = sha256(`p2w-credential:${this.credential}`).toString("hex");
    this.serverKey = serverKey;
  }

  checkCredential(supplied: string): boolean {
    return this.enabled && secretsEqual(supplied, this.credential);
  }

  /** True for a well-formed `Basic` header with user "pi" and the credential. */
  checkBasic(header: string | undefined): boolean {
    if (!this.enabled || !header) return false;
    const match = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(header);
    if (!match?.[1]) return false;
    let decoded: string;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(match[1], "base64"));
    } catch {
      return false;
    }
    const colon = decoded.indexOf(":");
    if (colon === -1) return false;
    const userOk = secretsEqual(decoded.slice(0, colon), BASIC_USERNAME);
    const passOk = this.checkCredential(decoded.slice(colon + 1));
    return userOk && passOk;
  }

  issueSession(now = Date.now()): string {
    const payload = `v1.${Math.floor(now / 1000) + SESSION_MAX_AGE_S}.${randomBytes(16).toString("hex")}`;
    return `${payload}.${this.sign(payload)}`;
  }

  verifySession(token: string | undefined, now = Date.now()): boolean {
    if (!this.enabled || !token) return false;
    const match = /^(v1\.(\d{1,12})\.[0-9a-f]{32})\.([0-9a-f]{64})$/.exec(token);
    if (!match?.[1] || !match[2] || !match[3]) return false;
    if (Number(match[2]) <= Math.floor(now / 1000)) return false;
    return secretsEqual(match[3], this.sign(match[1]));
  }

  private sign(payload: string): string {
    return createHmac("sha256", this.serverKey).update(`p2w-session:${this.binding}:${payload}`, "utf8").digest("hex");
  }
}

/**
 * One shared exponential backoff for every failed credential check. A
 * single-operator server has no trustworthy client address to key on, and a
 * bounded delay for the operator is acceptable; it caps guessing at about one
 * attempt per minute.
 */
export class AuthThrottle {
  static readonly BASE_DELAY_MS = 1_000;
  static readonly MAX_DELAY_MS = 60_000;
  /** Longer than the longest block, so waiting one out does not reset the backoff. */
  static readonly RESET_AFTER_MS = 5 * 60_000;

  private failures = 0;
  private lastFailureAt = 0;
  private blockedUntil = 0;

  retryAfterMs(now = Date.now()): number {
    this.expire(now);
    return Math.max(0, this.blockedUntil - now);
  }

  recordFailure(now = Date.now()): number {
    this.expire(now);
    this.failures += 1;
    this.lastFailureAt = now;
    const delay = Math.min(AuthThrottle.BASE_DELAY_MS * 2 ** Math.min(this.failures - 1, 31), AuthThrottle.MAX_DELAY_MS);
    this.blockedUntil = now + delay;
    return delay;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.lastFailureAt = 0;
    this.blockedUntil = 0;
  }

  private expire(now: number): void {
    if (this.failures > 0 && now - this.lastFailureAt >= AuthThrottle.RESET_AFTER_MS) this.recordSuccess();
  }
}

export function retryAfterSeconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}
