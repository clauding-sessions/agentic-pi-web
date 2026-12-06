import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthFlows, flowEvent, type AuthInteraction, type LoginRuntime } from "./auth-login.ts";
import type { ModelRegistryView } from "./pi-api.ts";
import type { AuthFlowEvent } from "./protocol.ts";

function setup(login: LoginRuntime["login"], known = ["openai"]) {
  const events: AuthFlowEvent[] = [];
  const registered: unknown[] = [];
  const runtime: LoginRuntime = {
    getProvider: (id) => (known.includes(id) ? { id } : undefined),
    registerNativeProvider: (provider) => {
      registered.push(provider);
      known.push((provider as { id: string }).id);
    },
    registerProvider: () => undefined,
    login,
  };
  const registry = { getRegisteredNativeProvider: (id: string) => (id === "llama.cpp" ? { id } : undefined) } as unknown as ModelRegistryView;
  const flows = new AuthFlows({ runtime: async () => runtime, deviceId: () => "device-1", registry: () => registry, notify: (_flowId, event) => events.push(event) });
  return { flows, events, registered };
}

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

test("a login's steps and questions go to the server; its answer reaches pi's prompt", async () => {
  let interaction: AuthInteraction | undefined;
  const { flows, events } = setup(async (_id, type, given, options) => {
    interaction = given;
    assert.equal(type, "oauth");
    assert.equal(options.getDeviceId(), "device-1");
    given.notify({ type: "auth_url", url: "https://auth.example/x", instructions: "Open it" });
    given.notify({ type: "unknown_kind" });
    const code = await given.prompt({ type: "manual_code", message: "Paste the code" });
    assert.equal(code, "abc");
    return { type: "oauth" };
  });
  const done = flows.login({ flowId: "f1", providerId: "openai", type: "oauth" });
  await nextTick();
  assert.ok(interaction);
  assert.deepEqual(events[0], { type: "auth_url", url: "https://auth.example/x", instructions: "Open it" });
  const prompt = events[1];
  assert.equal(prompt?.type, "prompt");
  assert.throws(() => flows.answer({ flowId: "f1", promptId: "other", value: "x" }), /No question/);
  flows.answer({ flowId: "f1", promptId: prompt?.type === "prompt" ? prompt.promptId : "", value: "abc" });
  assert.deepEqual(await done, {});
  assert.equal(events.length, 2);
});

test("cancel stops the login; a question closed by pi is announced; failures carry pi's message", async () => {
  const { flows, events } = setup(async (_id, _type, given) => {
    const closer = new AbortController();
    const first = given.prompt({ type: "manual_code", message: "Paste", signal: closer.signal }).catch((error: Error) => error.message);
    closer.abort();
    assert.equal(await first, "The question was closed.");
    await given.prompt({ type: "text", message: "Server URL" });
    return {};
  });
  const running = flows.login({ flowId: "f2", providerId: "openai", type: "api_key" });
  await nextTick();
  assert.equal(events[1]?.type, "prompt_closed");
  flows.cancel({ flowId: "f2" });
  await assert.rejects(running, (error: Error & { code?: string }) => error.code === "cancelled");

  const failing = setup(async () => {
    throw new Error("Invalid API key");
  });
  await assert.rejects(failing.flows.login({ flowId: "f3", providerId: "openai", type: "api_key" }), /Invalid API key/);
  await assert.rejects(failing.flows.login({ flowId: "f4", providerId: "nobody", type: "api_key" }), /does not know/);
  await assert.rejects(failing.flows.login({ flowId: "", providerId: "openai", type: "api_key" }), /Invalid login/);
});

test("a provider an extension registered (llama.cpp) is given to the login runtime", async () => {
  const { flows, registered } = setup(async () => ({}), []);
  await flows.login({ flowId: "f5", providerId: "llama.cpp", type: "api_key" });
  assert.deepEqual(registered, [{ id: "llama.cpp" }]);
});

test("device codes keep their interval and expiry; malformed events are dropped", () => {
  assert.deepEqual(flowEvent({ type: "device_code", userCode: "AB-12", verificationUri: "https://x/device", intervalSeconds: 5, expiresInSeconds: 900 }), {
    type: "device_code",
    userCode: "AB-12",
    verificationUri: "https://x/device",
    intervalSeconds: 5,
    expiresInSeconds: 900,
  });
  assert.equal(flowEvent({ type: "auth_url" }), undefined);
  assert.deepEqual(flowEvent({ type: "info", message: "Hi", links: [{ url: "https://x" }, { nope: 1 }] }), { type: "info", message: "Hi", links: [{ url: "https://x" }] });
});
