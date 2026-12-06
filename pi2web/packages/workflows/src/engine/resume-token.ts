// The one-time token of a wait's resume webhook (08 §8): a fresh one per run, kept only as
// its hash once the execution waits.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** A fresh token: the URL of a wait is valid once. */
export function newResumeToken(): string {
  return randomBytes(32).toString("base64url");
}

/** What the waiting state stores in place of the token. */
export function hashResumeToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Whether `token` is the one whose hash the waiting state keeps; compared in constant time. */
export function resumeTokenMatches(tokenHash: string, token: string): boolean {
  const expected = Buffer.from(tokenHash, "hex");
  const given = Buffer.from(hashResumeToken(token), "hex");
  return expected.length === given.length && expected.length > 0 && timingSafeEqual(expected, given);
}

/** The resume webhook's address (08 §8). */
export function resumeUrlFor(base: string, executionId: string, token: string): string {
  return `${base}/webhook-waiting/${encodeURIComponent(executionId)}/${token}`;
}
