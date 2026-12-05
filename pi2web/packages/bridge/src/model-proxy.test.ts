import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BridgeError, Peer } from "./channel.ts";
import { ModelEventStream, pickOptions, toWire, type WireEvent } from "./model-events.ts";
import { PROXY_API, registerModelProxy, sessionSelection } from "./model-proxy.ts";
import { ModelSource } from "./model-source.ts";
import type { ExtensionApi, ModelRegistryView, ModelView, ProviderConfigView } from "./pi-api.ts";
import { MODEL_CONTEXT_PART_CHARS, MODEL_EVENT, TO_SERVER } from "./protocol.ts";

const MODEL: ModelView = {
  id: "mock-1",
  name: "Mock 1",
  api: "openai-completions",
  provider: "mock",
  reasoning: true,
  input: ["text"],
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1000,
  maxTokens: 100,
};

async function pair(t: TestContext): Promise<{ pi: Peer; host: Peer }> {
  const dir = mkdtempSync(join(tmpdir(), "p2w-mp-"));
  const path = join(dir, "s");
  let server: Server | undefined;
  const accepted = new Promise<Socket>((resolve) => {
    server = createServer(resolve);
    server.listen(path);
  });
  const raw = connect(path);
  const host = new Peer(await accepted);
  const pi = new Peer(raw);
  pi.open();
  host.open();
  t.after(() => {
    pi.close();
    host.close();
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { pi, host };
}

/** A response as pi-ai streams it: one shared message that grows, a text, a thinking block with signature and a tool call. */
function fakeResponse(signal: AbortSignal | undefined, slow: boolean): ModelEventStream {
  const stream = new ModelEventStream();
  const message: Record<string, unknown> & { content: Record<string, unknown>[] } = {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "mock",
    model: "mock-1",
    usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0.01, output: 0.004, cacheRead: 0, cacheWrite: 0, total: 0.014 } },
    stopReason: "pending",
    timestamp: 5,
  };
  void (async () => {
    const push = (event: WireEvent) => stream.push({ ...event, partial: message });
    push({ type: "start" });
    message.content[0] = { type: "thinking", thinking: "" };
    push({ type: "thinking_start", contentIndex: 0 });
    (message.content[0] as { thinking: string }).thinking = "hm";
    push({ type: "thinking_delta", contentIndex: 0, delta: "hm" });
    message.content[0]!.thinkingSignature = "sig-1";
    push({ type: "thinking_end", contentIndex: 0, content: "hm" });
    message.content[1] = { type: "text", text: "" };
    push({ type: "text_start", contentIndex: 1 });
    for (const piece of ["Grüß ", "dich 👋"]) {
      if (slow) await new Promise((r) => setTimeout(r, 200));
      if (signal?.aborted) {
        stream.push({ type: "error", reason: "aborted", error: { ...message, stopReason: "aborted", errorMessage: "aborted" } });
        return;
      }
      (message.content[1] as { text: string }).text += piece;
      push({ type: "text_delta", contentIndex: 1, delta: piece });
    }
    push({ type: "text_end", contentIndex: 1, content: "Grüß dich 👋" });
    message.content[2] = { type: "toolCall", id: "call_1", name: "read", arguments: {} };
    push({ type: "toolcall_start", contentIndex: 2 });
    push({ type: "toolcall_delta", contentIndex: 2, delta: '{"path":"a"}' });
    const toolCall = { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a" } };
    message.content[2] = toolCall;
    push({ type: "toolcall_end", contentIndex: 2, toolCall });
    stream.push({ type: "done", reason: "toolUse", message: { ...message, stopReason: "toolUse" } });
  })();
  return stream;
}

/** The orchestrator's pi behind the runner, in one: the host side relays to a ModelSource over a fake registry. */
async function setup(t: TestContext, options: { slow?: boolean; offer?: unknown; registry?: Partial<ModelRegistryView> } = {}) {
  const { pi, host } = await pair(t);
  const seen: { messages?: unknown; options?: Record<string, unknown>; signal?: AbortSignal } = {};
  const registry = {
    find: (provider: string, id: string) => (provider === "mock" && id === "mock-1" ? MODEL : undefined),
    streamSimple: (_model: ModelView, context: { messages: unknown[] }, opts?: Record<string, unknown> & { signal?: AbortSignal }) => {
      seen.messages = context.messages;
      seen.options = opts;
      seen.signal = opts?.signal;
      return fakeResponse(opts?.signal, options.slow ?? false);
    },
    ...options.registry,
  } as unknown as ModelRegistryView;
  const ends = new Map<string, () => void>();
  const source = new ModelSource(
    () => registry,
    (id, event) => {
      const sent = host.notify(MODEL_EVENT, { id, event });
      if (event.type === "done" || event.type === "error") ends.get(id)?.();
      return sent;
    },
  );
  host.handle(TO_SERVER.modelOffer, () => options.offer ?? { providers: [{ id: "mock", models: [{ ...MODEL, provider: undefined, api: undefined }] }] });
  host.handle(TO_SERVER.modelContext, (p) => source.context(p));
  host.handle(TO_SERVER.modelCall, (p) => {
    const { id } = p as { id: string };
    const ended = new Promise<void>((resolve) => ends.set(id, resolve));
    source.stream(p);
    return ended.then(() => ({}));
  });
  host.handle(TO_SERVER.modelCancel, (p) => source.abort(p));
  const providers: [string, ProviderConfigView][] = [];
  const api = { registerProvider: (name: string, config: ProviderConfigView) => providers.push([name, config]) } as unknown as ExtensionApi;
  const registered = await registerModelProxy(api, pi, { model: undefined, modelRegistry: {} as ModelRegistryView, sessionManager: { getBranch: () => [] } as never });
  return { pi, host, providers, registered, seen };
}

const proxied = (config: ProviderConfigView): ModelView => ({ ...config.models[0]!, provider: "mock" }) as ModelView;

async function collect(stream: AsyncIterable<WireEvent>): Promise<WireEvent[]> {
  const out: WireEvent[] = [];
  for await (const event of stream) out.push(structuredClone(event));
  return out;
}

test("the offered models are registered under their provider's id, with the proxy's api and no credential", async (t) => {
  const { providers, registered } = await setup(t);
  assert.equal(registered, true);
  assert.equal(providers.length, 1);
  const [name, config] = providers[0]!;
  assert.equal(name, "mock");
  assert.equal(config.api, PROXY_API);
  assert.equal(config.apiKey, PROXY_API);
  assert.equal(config.models[0]?.api, PROXY_API);
  assert.equal(config.models[0]?.id, "mock-1");
});

test("without an offer nothing is registered", async (t) => {
  assert.equal((await setup(t, { offer: { providers: [] } })).registered, false);
});

test("a request crosses whole, in pieces, and its response is rebuilt event by event", async (t) => {
  const { providers, seen } = await setup(t);
  // Longer than one piece, with a surrogate pair right at the cut.
  const long = `${"x".repeat(MODEL_CONTEXT_PART_CHARS - 12)}😀${"y".repeat(MODEL_CONTEXT_PART_CHARS)}`;
  const messages = [{ role: "system", content: "Be brief." }, { role: "user", content: long, timestamp: 1 }];
  const config = providers[0]![1];
  const stream = config.streamSimple(proxied(config), { messages }, { apiKey: "sk-pc-own", headers: { "x-a": "1" }, reasoning: "high", maxTokens: 50, sessionId: "abc-1" });
  const events = await collect(stream);
  assert.deepEqual(seen.messages, messages);
  assert.deepEqual({ ...seen.options, signal: undefined }, { reasoning: "high", maxTokens: 50, sessionId: "abc-1", signal: undefined });
  assert.deepEqual(events.map((e) => e.type), ["start", "thinking_start", "thinking_delta", "thinking_end", "text_start", "text_delta", "text_delta", "text_end", "toolcall_start", "toolcall_delta", "toolcall_end", "done"]);
  const textEnd = events.find((e) => e.type === "text_end")!;
  assert.equal(textEnd.content, "Grüß dich 👋");
  const partial = textEnd.partial as { content: Record<string, unknown>[] };
  assert.equal(partial.content[0]?.thinkingSignature, "sig-1");
  assert.deepEqual(events.find((e) => e.type === "toolcall_end")!.toolCall, { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a" } });
  const final = (await stream.result()) as Record<string, unknown>;
  assert.equal(final.stopReason, "toolUse");
  assert.equal(final.api, "openai-completions");
  assert.deepEqual((final.content as unknown[]).length, 3);
  assert.equal((final.usage as { cost: { total: number } }).cost.total, 0.014);
});

test("Stop ends the response at once and stops the request on the other side", async (t) => {
  const { providers, seen } = await setup(t, { slow: true });
  const config = providers[0]![1];
  const controller = new AbortController();
  const stream = config.streamSimple(proxied(config), { messages: [] }, { signal: controller.signal });
  const events: WireEvent[] = [];
  for await (const event of stream) {
    events.push(event);
    if (event.type === "text_start") controller.abort();
  }
  assert.equal(events.at(-1)?.type, "error");
  assert.equal(events.at(-1)?.reason, "aborted");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(seen.signal?.aborted, true);
});

test("a dropped channel is a failure pi retries", async (t) => {
  const { providers, pi } = await setup(t, { slow: true });
  const config = providers[0]![1];
  const stream = config.streamSimple(proxied(config), { messages: [] }, {});
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();
  pi.close();
  const final = (await stream.result()) as { stopReason: string; errorMessage: string };
  assert.equal(final.stopReason, "error");
  assert.match(final.errorMessage, /connection.?lost/i);
});

test("an unknown model or a missing login is refused with a short text", async (t) => {
  const { providers } = await setup(t, { registry: { streamSimple: () => { throw new Error("No API key for mock"); } } });
  const config = providers[0]![1];
  const unknown = await config.streamSimple({ ...proxied(config), id: "mock-9" }, { messages: [] }, {}).result();
  assert.match((unknown as { errorMessage: string }).errorMessage, /no model mock\/mock-9/);
  const noAuth = await config.streamSimple(proxied(config), { messages: [] }, {}).result();
  assert.match((noAuth as { errorMessage: string }).errorMessage, /no working login for mock/);
});

test("options: only provider-neutral ones leave the PC", () => {
  const signal = new AbortController().signal;
  assert.deepEqual(
    pickOptions({ apiKey: "k", headers: { a: "b" }, env: { A: "1" }, signal, onPayload: () => 1, temperature: 0.2, toolChoice: "auto", thinkingBudgets: { low: 10, bogus: 1 }, cacheRetention: "long", sessionId: "../x" }),
    { temperature: 0.2, toolChoice: "auto", thinkingBudgets: { low: 10 }, cacheRetention: "long" },
  );
});

test("toWire drops partial and keeps signatures and final messages", () => {
  const partial = { role: "assistant", content: [{ type: "text", text: "a", textSignature: "s" }] };
  assert.deepEqual(toWire({ type: "text_end", contentIndex: 0, content: "a", partial }), { type: "text_end", contentIndex: 0, signature: "s" });
  assert.deepEqual(toWire({ type: "start", partial }), { type: "start", message: { ...partial, content: [] } });
  assert.deepEqual(toWire({ type: "error", reason: "error", error: { role: "assistant" } }), { type: "error", reason: "error", message: { role: "assistant" } });
  assert.equal(toWire({ type: "nope" }), undefined);
});

test("ModelSource refuses bad ids, oversized pieces and too many requests", () => {
  const source = new ModelSource(() => ({}) as ModelRegistryView, () => true);
  assert.throws(() => source.context({ id: "../x", part: "" }), BridgeError);
  assert.throws(() => source.context({ id: "a", part: "x".repeat(MODEL_CONTEXT_PART_CHARS + 1) }), BridgeError);
  for (let i = 0; i < 64; i++) source.context({ id: `c${i}`, part: "[" });
  assert.throws(() => source.context({ id: "c64", part: "[" }), /Too many/);
});

test("a resumed session's model is pi's pick on resume: its last model change, else its last answer's model", () => {
  const change = (provider: string, modelId: string) => ({ type: "model_change", provider, modelId });
  const answer = (provider: string, model: string) => ({ type: "message", message: { role: "assistant", provider, model } });
  assert.equal(sessionSelection([]), undefined);
  assert.deepEqual(sessionSelection([change("a", "1"), answer("b", "2")]), { provider: "b", modelId: "2" });
  assert.deepEqual(sessionSelection([answer("b", "2"), change("a", "1"), { type: "thinking_level_change", thinkingLevel: "high" }]), { provider: "a", modelId: "1", thinkingLevel: "high" });
  assert.equal(sessionSelection([{ type: "model_change", provider: 1, modelId: "x" }]), undefined);
});
