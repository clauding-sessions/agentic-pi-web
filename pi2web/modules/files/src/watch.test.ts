// The viewer's live refresh (from Pi Web's watch-route test): `connected`
// first, a `change` per visible change, released when the client goes.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { countFileWatches } from "./watch.ts";
import { fileUrl, filesApp } from "./test-support.ts";

type T = Parameters<typeof filesApp>[0];

async function open(t: T) {
  const app = filesApp(t);
  const root = mkdtempSync(join(app.base, "project-"));
  app.roots.allow(root);
  const file = join(root, "notes.md");
  writeFileSync(file, "one");
  const controller = new AbortController();
  const res = await app.fetch(fileUrl(file, "watch"), { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  /** The next event (name and data), skipping comment heartbeats. */
  const next = async (): Promise<{ event: string; data: unknown }> => {
    for (;;) {
      const end = buffered.indexOf("\n\n");
      if (end !== -1) {
        const block = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (event && data) return { event, data: JSON.parse(data) as unknown };
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done) throw new Error("stream ended");
      buffered += decoder.decode(chunk.value, { stream: true });
    }
  };
  return { ...app, root, file, reader, next, controller };
}

test("a watch says connected, then reports each change and a removal", async (t) => {
  const baseline = countFileWatches();
  const { file, next, reader } = await open(t);
  assert.deepEqual(await next(), { event: "connected", data: { filePath: file } });
  assert.equal(countFileWatches(), baseline + 1);
  writeFileSync(file, "two, longer");
  const change = await next();
  assert.equal(change.event, "change");
  assert.equal((change.data as { size: number }).size, 11);
  rmSync(file);
  const removed = await next();
  assert.equal(removed.event, "change");
  assert.equal((removed.data as { size: number }).size, 0);
  await reader.cancel();
  await waitFor(() => countFileWatches() === baseline);
});

test("a client gone without a cancel lets go of the watch when its request is aborted", async (t) => {
  const baseline = countFileWatches();
  const { next, controller } = await open(t);
  await next();
  assert.equal(countFileWatches(), baseline + 1);
  controller.abort();
  await waitFor(() => countFileWatches() === baseline);
});

test("a watch may wait for a file that does not exist yet, but only in an allowed folder", async (t) => {
  const app = filesApp(t);
  const root = mkdtempSync(join(app.base, "project-"));
  app.roots.allow(root);
  const later = await app.fetch(fileUrl(join(root, "later.md"), "watch"));
  assert.equal(later.status, 200);
  await later.body!.cancel();
  assert.equal((await app.fetch(fileUrl(join(app.base, "later.md"), "watch"))).status, 403);
  assert.equal((await app.fetch(fileUrl(join(root, "missing", "later.md"), "watch"))).status, 403);
  assert.equal((await app.fetch(fileUrl(root, "watch"))).status, 400);
});

async function waitFor(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ok(), "timed out");
}
