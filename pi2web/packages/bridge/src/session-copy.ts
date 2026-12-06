// A branch of a session copied into a new session (T14.4, T4.3/1–3, T7.3/1):
// pi's own SessionManager, opened on the file in an instance of its own,
// writes the copy (`createBranchedSession`, what pi's /fork and /clone run),
// so the session that runs on the file goes on undisturbed, a run included.
// Only the branch is copied, never the file's other branches. Extensions'
// `session_before_fork` hooks do not run: no session is replaced.
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { BridgeError } from "./channel.ts";
import { importPiSdk } from "./pi-sdk.ts";
import type { SessionCopyAnswer, SessionCopyRequest } from "./protocol.ts";

const ENTRY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_NAME = 500;

interface CopyManager {
  getEntry(id: string): { id: string; type: string; parentId: string | null; message?: { role?: string; content?: unknown } } | undefined;
  getLeafId(): string | null;
  getCwd(): string;
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getSessionDir(): string;
  getHeader(): unknown;
  getEntries(): readonly unknown[];
  createBranchedSession(leafId: string): string | undefined;
  newSession(options?: { parentSession?: string }): string | undefined;
  appendSessionInfo(name: string): string;
}

interface SessionSdk {
  VERSION: string;
  SessionManager: {
    open(path: string, sessionDir?: string, cwdOverride?: string): CopyManager;
    create(cwd: string, sessionDir?: string): CopyManager;
  };
}

function copyRequest(params: unknown): SessionCopyRequest {
  const { file, position, entryId, cwd, name } = (params ?? {}) as Partial<Record<keyof SessionCopyRequest, unknown>>;
  const valid =
    typeof file === "string" && isAbsolute(file) && file.endsWith(".jsonl") &&
    (position === "at" || position === "before") &&
    (entryId === null || (typeof entryId === "string" && ENTRY_ID.test(entryId))) &&
    !(position === "before" && entryId === null) &&
    (cwd === undefined || (typeof cwd === "string" && isAbsolute(cwd))) &&
    (name === undefined || (typeof name === "string" && name.length <= MAX_NAME));
  if (!valid) throw new BridgeError("bad_request", "Invalid copy request.");
  return { file, position, entryId, ...(cwd !== undefined ? { cwd } : {}), ...(name !== undefined ? { name } : {}) };
}

/** A user message's text, as pi's fork puts it back into the editor. */
function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part: { type?: unknown; text?: unknown }) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("");
}

export async function copySessionBranch(params: unknown, load: () => Promise<SessionSdk> = () => importPiSdk<SessionSdk>()): Promise<SessionCopyAnswer> {
  const request = copyRequest(params);
  if (!statSync(request.file, { throwIfNoEntry: false })?.isFile()) throw new BridgeError("not_found", "The session has not been saved yet.");
  const { SessionManager } = await load();
  const source = SessionManager.open(request.file, undefined, request.cwd);
  let target: string | null;
  let text: string | undefined;
  if (request.position === "at") {
    target = request.entryId ?? source.getLeafId();
    if (target === null || (request.entryId !== null && !source.getEntry(target))) throw new BridgeError("not_found", "The branch is not in this session.");
  } else {
    const entry = source.getEntry(request.entryId ?? "");
    if (!entry || entry.type !== "message" || entry.message?.role !== "user") throw new BridgeError("not_found", "Only a message of yours can be forked from.");
    target = entry.parentId;
    text = messageText(entry.message.content);
  }
  if (target === null) return { ...emptyCopy(SessionManager, source.getCwd(), request.file), ...(text !== undefined ? { text } : {}) };
  const file = source.createBranchedSession(target);
  if (!file) throw new BridgeError("failed", "pi did not write the copy.");
  // A branch without a message yet (a fork from the first one) is written by pi only with its first message.
  if (!existsSync(file)) writeNew(file, source.getSessionDir(), [source.getHeader(), ...source.getEntries()]);
  else if (request.name) source.appendSessionInfo(request.name);
  return { sessionId: source.getSessionId(), file, ...(text !== undefined ? { text } : {}) };
}

/** A copy of nothing (the source's first entry is the message forked from): a new session naming its parent. */
function emptyCopy(sdk: SessionSdk["SessionManager"], cwd: string, parent: string): SessionCopyAnswer {
  const manager = sdk.create(cwd);
  manager.newSession({ parentSession: parent });
  const file = manager.getSessionFile();
  if (!file) throw new BridgeError("failed", "pi did not name the copy's file.");
  writeNew(file, manager.getSessionDir(), [manager.getHeader()]);
  return { sessionId: manager.getSessionId(), file };
}

/** A copy pi has not written yet, written as pi writes a session file, so it can be opened. */
function writeNew(file: string, dir: string, lines: readonly unknown[]): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { flag: "wx", mode: 0o600 });
}
