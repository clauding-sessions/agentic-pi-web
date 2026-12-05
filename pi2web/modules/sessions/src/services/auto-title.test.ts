// The automatic title runs for this machine's new sessions only: a session on
// a remote PC has its folder and model there (T12.8/1).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerContext, SessionProcess } from "@pi2web/server";
import type { SessionCatalog } from "@pi2web/session-files";
import { TitleSettingsStore } from "../models/title-settings-store.ts";
import { autoTitle } from "./auto-title.ts";

type Listener = (event: { type: string; message?: unknown }) => void;

function fakeProc(remote: boolean): { proc: SessionProcess; emit: Listener } {
  const listeners: Listener[] = [];
  const proc = {
    sessionId: remote ? "remote.d-x.s1" : "s1",
    cwd: remote ? "/@remote/d-x/home/pc/project" : "/tmp",
    created: true,
    remote: remote ? { deviceId: "d-x", deviceName: "Build box", connected: true } : undefined,
    client: {
      onEvent: (listener: Listener) => {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
      request: async () => ({ model: { provider: "mock", id: "mock-1" } }),
    },
  };
  return { proc: proc as unknown as SessionProcess, emit: (event) => [...listeners].forEach((l) => l(event)) };
}

test("a new session's first message asks for a title here; a remote PC's session does not", async () => {
  const runs: string[] = [];
  let started: ((proc: SessionProcess) => void) | undefined;
  const ctx = {
    log: { info() {}, warn() {}, error() {} },
    processes: {
      onStart: (listener: (proc: SessionProcess) => void) => ((started = listener), () => undefined),
      runOnce: async (_args: readonly string[], _input: string, options: { cwd: string }) => {
        runs.push(options.cwd);
        return { events: [] };
      },
    },
  } as unknown as ServerContext;
  autoTitle(ctx, { invalidate() {} } as unknown as SessionCatalog, new TitleSettingsStore("/nonexistent-state"));
  const message = { type: "message_end", message: { role: "user", content: "Fix the build" } };

  for (const remote of [true, false]) {
    const { proc, emit } = fakeProc(remote);
    started?.(proc);
    emit(message);
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(runs, ["/tmp"]);
});
