// Push routes and the completion push on the fake pi: the key and its file,
// S12's limits on endpoints, who gets which words, when nothing is sent, and
// a gone subscription dropped.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ServerContext, SessionProcess } from "@pi2web/server";
import { fakePiTestApp } from "@pi2web/server/testing";
import { checkEndpoint } from "./services/push-endpoints.ts";
import { announcesCompletion, createNotifyModule } from "./index.ts";
import { PushNotifier, fitPayload, type PushSender } from "./services/push-notifier.ts";
import { MAX_SUBSCRIPTIONS } from "./models/push-store.ts";
import { PUSH_LOCALES, PUSH_TEXTS } from "./views/push-texts.ts";
import { testBrowser } from "./test-support.ts";
import { MAX_PLAINTEXT_BYTES, fromBase64Url } from "./models/web-push.ts";

const FCM = "https://fcm.googleapis.com/fcm/send/abc:def";

interface Sent {
  endpoint: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

function setup(t: { after(fn: () => unknown): void }, env: Record<string, string> = {}, status = 201) {
  const state = mkdtempSync(join(tmpdir(), "p2w-push-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const sent: Sent[] = [];
  let answer = status;
  const send: PushSender = (request) => {
    sent.push(request);
    return Promise.resolve(answer);
  };
  const app = fakePiTestApp([createNotifyModule({ send })], { P2W_STATE_DIR: state, ...env });
  t.after(() => app.processes.closeAll());
  return { ...app, state, sent, answer: (next: number) => (answer = next) };
}

const subscribe = (endpoint: string, keys = testBrowser().keys, locale?: string) => ({ subscription: { endpoint, keys, expirationTime: null }, ...(locale ? { locale } : {}) });

/** Waits until `check` holds (the push goes out after pi's event, off the request). */
async function eventually(check: () => boolean, ms = 3_000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("the key: made once, kept in push.json (0600), the private half never answered", async (t) => {
  const { call, state } = setup(t);
  const first = (await (await call("/api/push/config")).json()) as any;
  assert.equal(fromBase64Url(first.publicKey)?.length, 65);
  assert.deepEqual(Object.keys(first), ["publicKey"]);
  assert.equal(((await (await call("/api/push/config")).json()) as any).publicKey, first.publicKey);
  const file = join(state, "push.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).vapidKeys.publicKey, first.publicKey);
});

test("a broken push.json starts afresh with a new key", async (t) => {
  const state = mkdtempSync(join(tmpdir(), "p2w-push-broken-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  writeFileSync(join(state, "push.json"), "{not json", { mode: 0o600 });
  const warnings: string[] = [];
  const notifier = new PushNotifier({ stateDir: state, subject: "mailto:a@b.c", extraHosts: [], warn: (m) => warnings.push(m) });
  assert.equal(fromBase64Url(await notifier.publicKey())?.length, 65);
  assert.equal(warnings.length, 1);
  assert.equal(JSON.parse(readFileSync(join(state, "push.json"), "utf8")).version, 1);
});

test("S12: only the browsers' push services over https on the standard port, plus P2W_PUSH_HOSTS", async (t) => {
  for (const endpoint of [
    FCM,
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://web.push.apple.com/QGuQyavXutnMH",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB",
  ]) {
    assert.equal(checkEndpoint(endpoint).ok, true, endpoint);
  }
  for (const endpoint of [
    "http://fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com:8443/fcm/send/x",
    "https://user:pw@fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com.evil.example/x",
    "https://evil-notify.windows.com/x",
    "https://a.b.notify.windows.com/x",
    "https://notify.windows.com/x",
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://localhost/x",
    "https://router.local/x",
    "file:///etc/passwd",
    "not a url",
    `${FCM}/${"a".repeat(2048)}`,
  ]) {
    assert.equal(checkEndpoint(endpoint).ok, false, endpoint);
  }
  assert.equal(checkEndpoint("https://push.example.org/x", ["push.example.org"]).ok, true);

  const { call } = setup(t, { P2W_PUSH_HOSTS: "push.example.org" });
  assert.equal((await call("/api/push/subscribe", subscribe(FCM))).status, 200);
  assert.equal((await call("/api/push/subscribe", subscribe("https://push.example.org/sub/1"))).status, 200);
  const refused = await call("/api/push/subscribe", subscribe("https://169.254.169.254/latest/meta-data"));
  assert.equal(refused.status, 400);
  assert.deepEqual(await refused.json(), { error: "This push service is not allowed." });
  const badKeys = await call("/api/push/subscribe", subscribe(FCM, { p256dh: "AAAA", auth: "AAAA" }));
  assert.equal(badKeys.status, 400);
  assert.deepEqual(await badKeys.json(), { error: "Invalid push subscription." });
  assert.equal((await call("/api/push/subscribe", { subscription: { endpoint: FCM } })).status, 400);
  assert.equal((await call("/api/push/subscribe", "x", "POST", { "content-type": "text/plain" })).status, 415);
});

test(`at most ${MAX_SUBSCRIPTIONS} devices: a new one replaces the oldest, the same endpoint renews its entry`, async (t) => {
  const { call, state } = setup(t);
  for (let i = 0; i < MAX_SUBSCRIPTIONS + 3; i++) {
    assert.equal((await call("/api/push/subscribe", subscribe(`${FCM}${i}`))).status, 200);
  }
  await call("/api/push/subscribe", subscribe(`${FCM}5`, testBrowser().keys, "de"));
  const stored = JSON.parse(readFileSync(join(state, "push.json"), "utf8")).subscriptions as { endpoint: string; locale: string }[];
  assert.equal(stored.length, MAX_SUBSCRIPTIONS);
  assert.equal(stored[0]?.endpoint, `${FCM}3`);
  assert.deepEqual(stored.at(-1), { ...stored.at(-1), endpoint: `${FCM}5`, locale: "de" });
  assert.equal(stored.filter((s) => s.endpoint === `${FCM}5`).length, 1);
});

test("a finished run pushes to every device in its language, signed and encrypted for it", async (t) => {
  const { call, processes, sent } = setup(t);
  const english = testBrowser();
  const german = testBrowser();
  await call("/api/push/subscribe", subscribe(FCM, english.keys, "en"));
  await call("/api/push/subscribe", subscribe("https://updates.push.services.mozilla.com/wpush/v2/x", german.keys, "de"));
  await call("/api/push/subscribe", subscribe("https://web.push.apple.com/y", testBrowser().keys, "fr"));
  const proc = await processes.open({ cwd: "/tmp", sessionId: "s-1" });
  await proc.client.request({ type: "prompt", message: "hi" });
  await eventually(() => sent.length === 3);

  const [toEnglish, toGerman] = sent;
  assert.ok(toEnglish && toGerman);
  assert.deepEqual(JSON.parse(english.decrypt(toEnglish.body).toString()), {
    title: "Session complete",
    body: "Task finished.",
    url: "/?session=s-1",
    tag: "pi-session-complete:s-1",
  });
  assert.equal(JSON.parse(german.decrypt(toGerman.body).toString()).title, "Session abgeschlossen");
  assert.equal(toEnglish.headers["Content-Encoding"], "aes128gcm");
  assert.equal(toEnglish.headers.Urgency, "high");
  assert.match(toEnglish.headers.Authorization ?? "", /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
  const claims = JSON.parse(Buffer.from((toEnglish.headers.Authorization ?? "").split(".")[1] ?? "", "base64url").toString());
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "https://www.npmjs.com/package/pi2web");
});

test("no push for a stopped run, while a subagent of the session works, or without devices", async (t) => {
  const { call, processes, sent } = setup(t, { P2W_PUSH_SUBJECT: "mailto:ops@example.org" });
  const proc = await processes.open({ cwd: "/tmp", sessionId: "s-2" });
  await proc.client.request({ type: "prompt", message: "nobody listens" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(sent.length, 0);

  await call("/api/push/subscribe", subscribe(FCM));
  await proc.client.request({ type: "hold" });
  await proc.client.request({ type: "abort" });
  processes.activeSubagents = () => [{ sessionId: "child", parentSessionId: "s-2" }];
  await proc.client.request({ type: "prompt", message: "parent run ends, child still runs" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(sent.length, 0);

  processes.activeSubagents = () => [];
  await proc.client.request({ type: "prompt", message: "the last report" });
  await eventually(() => sent.length === 1);
  const claims = JSON.parse(Buffer.from((sent[0]?.headers.Authorization ?? "").split(".")[1] ?? "", "base64url").toString());
  assert.equal(claims.sub, "mailto:ops@example.org");
});

test("a push service answering 404 or 410 drops the subscription; other failures keep it", async (t) => {
  const { call, processes, sent, state, answer } = setup(t, {}, 410);
  await call("/api/push/subscribe", subscribe(FCM));
  await call("/api/push/subscribe", subscribe(`${FCM}2`));
  const proc = await processes.open({ cwd: "/tmp", sessionId: "s-3" });
  answer(500);
  await proc.client.request({ type: "prompt", message: "a" });
  await eventually(() => sent.length === 2);
  const stored = () => JSON.parse(readFileSync(join(state, "push.json"), "utf8")).subscriptions.length as number;
  assert.equal(stored(), 2);
  answer(410);
  await proc.client.request({ type: "prompt", message: "b" });
  await eventually(() => sent.length === 4 && stored() === 0);
});

test("workflow pushes go to every device; a long body is cut to fit one record", async (t) => {
  const state = mkdtempSync(join(tmpdir(), "p2w-push-wf-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const sent: Sent[] = [];
  const notifier = new PushNotifier({ stateDir: state, subject: "mailto:a@b.c", extraHosts: [], warn: () => {}, send: (r) => (sent.push(r), Promise.resolve(201)) });
  assert.equal(await notifier.notify({ title: "t", body: "b", url: "/workflows", tag: "x" }), 0);
  const browser = testBrowser();
  await notifier.subscribe({ endpoint: FCM, keys: browser.keys });
  const long = { title: "T".repeat(500), body: "語".repeat(5_000), url: "/workflows/w1", tag: "pi-workflow:w1" };
  assert.equal(await notifier.notify(long), 1);
  const payload = JSON.parse(browser.decrypt(sent[0]?.body ?? new Uint8Array()).toString());
  assert.equal(payload.title.length, 200);
  assert.ok(payload.body.length === 1_000 && payload.body.endsWith("…"));
  // A long address leaves less room: the body gives way, a character is never split.
  const crowded = JSON.parse(fitPayload({ ...long, body: "😀".repeat(2_000), url: `/${"u".repeat(3_000)}` }).toString());
  assert.ok(crowded.body.length < 500 && crowded.body.endsWith("…") && !/[\uD800-\uDBFF]…$/.test(crowded.body));
  assert.ok(fitPayload({ ...long, url: `/${"u".repeat(3_000)}` }).length <= MAX_PLAINTEXT_BYTES);
  assert.equal(payload.url, "/workflows/w1");
});

test("the words match the web app's messages in every language", () => {
  for (const locale of PUSH_LOCALES) {
    const file = readFileSync(join(import.meta.dirname, `../../../packages/web/lib/i18n/messages/${locale}.ts`), "utf8");
    const message = (key: string) => new RegExp(`"${key.replace(".", "\\.")}": "([^"]*)"`).exec(file)?.[1];
    assert.equal(message("i18n.sessionComplete"), PUSH_TEXTS[locale].sessionComplete, locale);
    assert.equal(message("i18n.taskFinished"), PUSH_TEXTS[locale].taskFinished, locale);
  }
});

test("side chats, subagents, workflow agents and builders announce nothing themselves", () => {
  const proc = (relation?: string) => ({ sessionId: "s", relation }) as unknown as SessionProcess;
  const ctxFor = (p: SessionProcess) => ({ processes: { get: () => p, activeSubagents: () => [] } }) as unknown as ServerContext;
  for (const relation of ["side", "subagent", "workflow", "builder"]) {
    const p = proc(relation);
    assert.equal(announcesCompletion(ctxFor(p), p, { type: "agent_settled", aborted: false }), false, relation);
  }
  for (const relation of [undefined, "chat-only"]) {
    const p = proc(relation);
    assert.equal(announcesCompletion(ctxFor(p), p, { type: "agent_settled", aborted: false }), true, String(relation));
    assert.equal(announcesCompletion(ctxFor(p), p, { type: "agent_settled", aborted: true }), false, String(relation));
  }
  // A process pi has left (stopped, or switched to another session) is not the session's any more.
  const gone = proc();
  assert.equal(announcesCompletion({ processes: { get: () => undefined, activeSubagents: () => [] } } as unknown as ServerContext, gone, { type: "agent_settled" }), false);
});
