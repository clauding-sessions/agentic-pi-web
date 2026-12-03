// For the tests of the chat routes: the app with the fake pi or with the real
// system pi (and a mock model), and a page's event stream read in the background.
import assert from "node:assert/strict";
import { fakePiTestApp, realPiTestApp, skipWithoutPi, testBridge, type Call } from "@pi2web/server/testing";
import { chatModule } from "./index.ts";

export { skipWithoutPi, type Call };
export type Event = { type: string } & Record<string, unknown>;

/** The chat module on the system pi with `agentDir`. */
export const realPiApp = (t: { after(fn: () => unknown): void }, home: string, agentDir: string) => realPiTestApp(t, [chatModule], home, agentDir);

/** The same with the bridge extension in every pi. */
export const realPiAppWithBridge = async (t: { after(fn: () => unknown): void }, home: string, agentDir: string) =>
  realPiTestApp(t, [chatModule], home, agentDir, await testBridge(t));

/** The chat module on the fake pi. */
export const fakePiApp = (env: Record<string, string> = {}, path?: string) => fakePiTestApp([chatModule], env, path);

/** A page's event stream, read in the background. */
export async function stream(call: Call, sessionId: string) {
  const res = await call(`/api/agent/${sessionId}/events`);
  const body = res.body;
  assert.ok(body, "the stream has a body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const events: Event[] = [];
  let buffer = "";
  let wake = () => {};
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const data = /^data: (.*)$/m.exec(buffer.slice(0, end))?.[1];
        buffer = buffer.slice(end + 2);
        if (data) events.push(JSON.parse(data) as Event);
      }
      wake();
    }
  })();
  const until = async (ok: (events: Event[]) => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms;
    while (!ok(events)) {
      if (Date.now() > deadline) assert.fail(`timed out; got ${events.map((e) => e.type).join(", ")}`);
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, 100);
      });
    }
  };
  return { events, until, close: () => reader.cancel() };
}

export const has = (type: string) => (events: Event[]) => events.some((e) => e.type === type);
export const textDeltas = (events: Event[]) =>
  events.filter((e) => e.type === "message_update" && (e.assistantMessageEvent as Event).type === "text_delta").length;
