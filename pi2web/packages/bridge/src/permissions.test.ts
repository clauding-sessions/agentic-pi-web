// The bridge's permission gate (permissions.ts): every call asks the server;
// no answer blocks; an asked call is pi's select dialog, closed means denied,
// and its end is reported either way.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Peer } from "./channel.ts";
import { checkToolCall } from "./permissions.ts";
import type { DialogOptions, ExtensionContext, ToolCallEvent } from "./pi-api.ts";

const event = (toolName: string, input: unknown): ToolCallEvent => ({ type: "tool_call", toolCallId: "c1", toolName, input });

function fakeCtx(choice: string | undefined) {
  const dialogs: { title: string; options: string[]; opts?: DialogOptions }[] = [];
  const signal = new AbortController().signal;
  const ctx = {
    hasUI: true,
    signal,
    ui: {
      select: async (title: string, options: string[], opts?: DialogOptions) => {
        dialogs.push({ title, options, ...(opts ? { opts } : {}) });
        return choice;
      },
    },
  } as unknown as ExtensionContext;
  return { ctx, dialogs, signal };
}

function fakePeer(answer: unknown | Error) {
  const sent: [string, unknown][] = [];
  const peer = {
    request: async (method: string, params?: unknown) => {
      sent.push([method, params]);
      if (method === "permission.settled") return {};
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as Peer;
  return { peer, sent };
}

test("the server's allow and deny pass through; only the command and path go over the channel", async () => {
  const { ctx, dialogs } = fakeCtx(undefined);
  const allow = fakePeer({ action: "allow" });
  assert.equal(await checkToolCall(allow.peer, event("bash", { command: "ls", timeout: 5 }), ctx), undefined);
  assert.deepEqual(allow.sent, [["permission.check", { toolCallId: "c1", toolName: "bash", command: "ls" }]]);
  const deny = fakePeer({ action: "deny", reason: "No." });
  assert.deepEqual(await checkToolCall(deny.peer, event("write", { path: "a", content: "x".repeat(10) }), ctx), { block: true, reason: "No." });
  assert.deepEqual(deny.sent[0]?.[1], { toolCallId: "c1", toolName: "write", path: "a" });
  assert.equal(dialogs.length, 0);
});

test("a call outside the sandbox says so to the server", async () => {
  const { ctx } = fakeCtx(undefined);
  const { peer, sent } = fakePeer({ action: "allow" });
  await checkToolCall(peer, event("boil", {}), ctx, true);
  assert.deepEqual(sent, [["permission.check", { toolCallId: "c1", toolName: "boil", outsideSandbox: true }]]);
});

test("no server, a failed request or a strange answer blocks", async () => {
  const { ctx } = fakeCtx("Allow");
  for (const peer of [undefined, fakePeer(new Error("gone")).peer, fakePeer({ action: "maybe" }).peer]) {
    assert.equal((await checkToolCall(peer, event("bash", { command: "ls" }), ctx))?.block, true);
  }
});

test("an asked call shows the dialog with the run's signal; allow, allow in the session, deny, closed", async () => {
  const ask = { action: "ask", title: "Allow bash?\n\nrm -rf x", token: "a".repeat(32) };
  for (const [choice, blocked, remembered] of [["Allow", false, false], ["Allow in this session", false, true], ["Deny", true, false], [undefined, true, false]] as const) {
    const { ctx, dialogs, signal } = fakeCtx(choice);
    const { peer, sent } = fakePeer(ask);
    const result = await checkToolCall(peer, event("bash", { command: "rm -rf x" }), ctx);
    assert.equal(result?.block === true, blocked, String(choice));
    assert.deepEqual(dialogs, [{ title: ask.title, options: ["Allow", "Allow in this session", "Deny"], opts: { signal, blockedKind: "permission" } }]);
    assert.deepEqual(sent.at(-1), ["permission.settled", { token: ask.token, remember: remembered }]);
  }
});
