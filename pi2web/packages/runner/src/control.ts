// The runner's answers on the control channel. Each request id is answered
// once: a request the orchestrator resends after a reconnect gets the answer
// it missed, never a second run (threat model R20).
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { samePath } from "@pi2web/files";
import {
  methodAvailable,
  parseParams,
  SESSION_METHOD_NAMES,
  type ControlRequest,
  type ControlResponse,
  type Method,
  type MethodParams,
  type MethodResult,
  type RunnerStatus,
  type SessionMethod,
  type WorkspaceWriteMethod,
} from "@pi2web/remote-protocol";
import type { RunnerIdentity } from "@pi2web/remote-tls";
import { findSessionFile } from "@pi2web/session-files";
import type { TLSSocket } from "node:tls";
import { checkFolder } from "./folders.ts";
import type { RunnerSettings } from "./settings.ts";
import { RequestError } from "./control-error.ts";
import { WORKSPACE_METHOD_NAMES, type Workspace, type WorkspaceMethod } from "./workspace.ts";
import { WORKSPACE_WRITE_METHOD_NAMES, type WorkspaceWriter } from "./workspace-write.ts";
import type { Maintenance } from "./maintenance.ts";


/** What a request may use of the runner. */
export interface ControlHost {
  identity: RunnerIdentity;
  settings(): RunnerSettings;
  /** The status for a connection with this negotiated minor version. */
  status(minor: number): RunnerStatus;
  workspace: Workspace;
  /** Changes in the allowed folders, the `@` index and worktrees (1.6). */
  writer: WorkspaceWriter;
  maintenance: Maintenance;
  sessionsDir(): Promise<string>;
  liveSession(id: string): { id: string } | undefined;
  /** A run of this session whose end the orchestrator has not acknowledged yet. */
  endingSession(id: string): boolean;
  liveSessionCount(): number;
  startSession(spec: { id: string; cwd: string; sessionArgs: string[]; params: MethodParams<"session.start"> }): Promise<void>;
  stopSession(id: string): Promise<boolean>;
  /** A method on one running session, answered by its pi (session-methods.ts, 1.5). */
  sessionMethod<M extends SessionMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M>>;
  /** The PC's own models for the selector (pc-models.ts, 1.5). */
  models(): Promise<MethodResult<"models.list">>;
}

/** The connection a request came on: the TLS socket (renewal proofs) and the listener key it used. */
export interface RequestConnection {
  socket: TLSSocket;
  pin: string;
  minor: number;
}

const ANSWERS_KEPT = 256;

export class ControlAnswers {
  private readonly answers = new Map<string, Promise<ControlResponse>>();
  private readonly host: ControlHost;

  constructor(host: ControlHost) {
    this.host = host;
  }

  answer(request: ControlRequest, connection: RequestConnection): Promise<ControlResponse> {
    const known = this.answers.get(request.id);
    if (known) return known;
    const answer = this.run(request, connection).then(
      (result): ControlResponse => ({ type: "response", id: request.id, ok: true, result }),
      (error: unknown): ControlResponse => ({
        type: "response",
        id: request.id,
        ok: false,
        error: error instanceof RequestError ? { code: error.code, message: error.message } : { code: "failed", message: "The request failed on the remote PC." },
      }),
    );
    this.answers.set(request.id, answer);
    if (this.answers.size > ANSWERS_KEPT) this.answers.delete(this.answers.keys().next().value ?? "");
    return answer;
  }

  private async run(request: ControlRequest, connection: RequestConnection): Promise<unknown> {
    const check = parseParams(request);
    if (!check.ok) throw new RequestError(check.code, check.message);
    if (!methodAvailable(check.method, connection.minor)) throw new RequestError("unsupported_method", `${check.method} needs a newer protocol.`);
    const { host } = this;
    const method: Method = check.method;
    if (this.isWorkspace(method)) return host.workspace.answer(method, check.params as never);
    if ((WORKSPACE_WRITE_METHOD_NAMES as readonly string[]).includes(method)) return host.writer.answer(method as WorkspaceWriteMethod, check.params as never);
    if ((SESSION_METHOD_NAMES as readonly string[]).includes(method)) return host.sessionMethod(method as SessionMethod, check.params as never);
    switch (method) {
      case "status.get":
        return host.status(connection.minor);
      case "session.start":
        return this.startSession(check.params as MethodParams<"session.start">);
      case "session.stop": {
        const { sessionId } = check.params as MethodParams<"session.stop">;
        if (!(await host.stopSession(sessionId))) throw new RequestError("not_found", "No such session runs on the remote PC.");
        return {};
      }
      case "device.key":
        return host.identity.prepareRenewal(connection.socket);
      case "device.certificate":
        try {
          host.identity.installCertificate((check.params as MethodParams<"device.certificate">).certificate);
        } catch (error) {
          throw new RequestError("invalid_params", error instanceof Error ? error.message : "The certificate was refused.");
        }
        return {};
      case "maintenance.pi":
        return host.maintenance.pi(check.params as MethodParams<"maintenance.pi">);
      case "maintenance.run":
        return host.maintenance.run(check.params as MethodParams<"maintenance.run">);
      case "models.list":
        return host.models();
      case "listener.pins":
        try {
          host.identity.setPins((check.params as MethodParams<"listener.pins">).pins, connection.pin);
        } catch (error) {
          throw new RequestError("not_allowed", error instanceof Error ? error.message : "The pins were refused.");
        }
        return {};
    }
  }

  private isWorkspace(method: Method): method is WorkspaceMethod {
    return (WORKSPACE_METHOD_NAMES as readonly string[]).includes(method);
  }

  private async startSession(params: MethodParams<"session.start">): Promise<{ sessionId: string }> {
    const { host } = this;
    const settings = host.settings();
    const folder = await checkFolder(params.cwd, settings.folders);
    if (!folder.ok) throw new RequestError("not_allowed", folder.message);
    if (params.sessionId && host.liveSession(params.sessionId)) return { sessionId: params.sessionId };
    if (host.maintenance.updating) throw new RequestError("busy", "An update runs on the remote PC; try again once it has ended.");
    // The orchestrator first takes the old run's end; a new run of the same session is a new stream.
    if (params.sessionId && host.endingSession(params.sessionId)) throw new RequestError("busy", "The session is still ending; try again in a moment.");
    if (host.liveSessionCount() >= settings.maxSessions) throw new RequestError("busy", `The remote PC runs ${settings.maxSessions} sessions already.`);
    let sessionArgs: string[];
    let id: string;
    if (params.sessionId) {
      id = params.sessionId;
      const file = await findSessionFile(await host.sessionsDir(), id);
      if (!file) throw new RequestError("not_found", "No session with this id on the remote PC.");
      const fileCwd = await realpath(file.cwd).catch(() => undefined);
      if (!fileCwd || !samePath(fileCwd, folder.path)) throw new RequestError("invalid_params", "The session belongs to another folder.");
      sessionArgs = ["--session", file.path];
    } else {
      id = randomUUID();
      sessionArgs = ["--session-id", id];
    }
    await host.startSession({ id, cwd: folder.path, sessionArgs, params });
    return { sessionId: id };
  }
}
