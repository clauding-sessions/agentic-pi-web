// The watch itself (Pi Web's watch-route test, the watcher's part): a failing
// watcher is let go once; an event that changes nothing visible is dropped.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync, type watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { watchFile } from "./watch.ts";

function fakeWatch() {
  const watchers: Array<EventEmitter & { close(): void; closed: number; fire(name: string): void }> = [];
  const fn = ((_dir: string, listener: (event: string, name: string) => void) => {
    const w = Object.assign(new EventEmitter(), { closed: 0, close() { w.closed++; }, fire: (name: string) => listener("change", name) });
    watchers.push(w);
    return w;
  }) as unknown as typeof watch;
  return { fn, watchers };
}

test("a watcher that fails is reported once and closed", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-watch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { fn, watchers } = fakeWatch();
  let errors = 0;
  const handle = watchFile(join(dir, "a.txt"), () => {}, () => errors++, fn);
  watchers[0]!.emit("error", new Error("watched folder went away"));
  watchers[0]!.emit("error", new Error("again"));
  assert.equal(errors, 1);
  assert.equal(watchers[0]!.closed, 1);
  handle.close();
  assert.equal(watchers[0]!.closed, 1);
});

test("only visible changes of the watched name are reported", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-watch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "a.txt");
  writeFileSync(file, "one");
  const { fn, watchers } = fakeWatch();
  const changes: number[] = [];
  watchFile(file, (c) => changes.push(c.size), () => {}, fn);
  const w = watchers[0]!;
  w.fire("a.txt");
  w.fire("other.txt");
  writeFileSync(join(dir, "other.txt"), "x");
  w.fire("other.txt");
  assert.deepEqual(changes, [], "a read or a neighbour is no change");
  writeFileSync(file, "three");
  w.fire("a.txt");
  w.fire("a.txt");
  assert.deepEqual(changes, [5]);
  rmSync(file);
  w.fire("a.txt");
  w.fire("a.txt");
  assert.deepEqual(changes, [5, 0]);
});
