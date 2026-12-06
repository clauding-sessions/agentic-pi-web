/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// The remote PC's sandbox grant list (T12.3/4) against the real system pi and
// bubblewrap: a folder in the PC's hidden home is reachable once the runner's
// settings grant it, writable with write access, and hidden again once the
// grant is taken back, in the running session (`pi2web-runner sandbox folders`
// tells the service, which sets each sandbox up again).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readSettings, writeSettings } from "@pi2web/runner";
import { findLauncher } from "@pi2web/sandbox";
import { skipWithoutPi } from "@pi2web/server/testing";
import { events, json, remotePcApp, until } from "./remote.test-support.ts";

const skip = skipWithoutPi || (findLauncher(process.platform, process.env.PATH)?.platform === "linux" ? false : "no bubblewrap installed");
const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));

test("real pi on a remote PC: the runner's sandbox grants reach its sessions, and changes reach the running ones", { skip, timeout: 180_000 }, async (t) => {
  const reply = (request: any) => {
    const last = request.messages?.at(-1);
    if (last?.role === "tool") return ["Done"];
    const text = textOf(last);
    return text.startsWith("run ") ? { toolCalls: [{ name: "bash", arguments: { command: text.slice(4) } }] } : ["Hi"];
  };
  const app = await remotePcApp(t, { llm: { reply }, settings: { approvals: false } });
  const shared = join(app.root, "pc", "shared");
  mkdirSync(shared);
  writeFileSync(join(shared, "note.txt"), "shared note\n");
  const runnerDir = join(app.root, "pc", "runner");
  const grant = (sandboxFolders: { path: string; access: "read" | "write" }[]) => {
    writeSettings(runnerDir, { ...readSettings(runnerDir), sandboxFolders });
    app.runner.settingsChanged();
  };
  grant([{ path: shared, access: "write" }]);

  const { sessionId } = await json(app.call("/api/agent/new", { cwd: `/@remote/${app.deviceId}${app.project}`, type: "ensure_session" }));
  const stream = await events(app.call, sessionId);
  t.after(() => stream.close());
  const run = async (command: string) => {
    const before = stream.seen.filter((e) => e.type === "agent_end").length;
    await app.call(`/api/agent/${sessionId}`, { type: "prompt", message: `run ${command}` });
    await until(() => stream.seen.filter((e) => e.type === "agent_end").length > before, "the reply");
    const result = stream.seen.findLast((e) => e.type === "tool_execution_end");
    return textOf(result?.result);
  };

  assert.equal((await json(app.call(`/api/agent/${sessionId}`, { type: "get_sandbox" }))).data.state, "on");
  assert.match(await run(`cat ${join(shared, "note.txt")}`), /shared note/);
  await run(`echo made > ${join(shared, "made.txt")}`);
  assert.equal(readFileSync(join(shared, "made.txt"), "utf8"), "made\n");

  grant([]);
  // The refresh reaches the bridge asynchronously.
  await until(async () => /No such file or directory/.test(await run(`cat ${join(shared, "note.txt")}`)), "the grant taken back");
});
