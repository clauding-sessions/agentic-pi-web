// From Pi Web's lib/project-groups.test.mjs. The Windows path variants are gone
// (Linux and macOS only); project keys come from the server, as on these systems.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { getProjectActivity } = await createJiti(import.meta.url).import("./project-groups.ts");

function session(id, projectRoot, modified) {
  return { id, path: `${id}.jsonl`, cwd: projectRoot, projectRoot, projectKey: projectRoot, created: modified, modified, messageCount: 1, firstMessage: id };
}

test("running and unread counts aggregate under the stable project identity", () => {
  const first = session("first", "/home/alex/project", "2026-08-12T00:00:00.000Z");
  const second = session("second", "/home/alex/project", "2026-08-13T00:00:00.000Z");
  const activity = getProjectActivity([first, second], new Set(["first", "second"]), new Set(["second"]));
  assert.deepEqual(activity.get(first.projectKey), { running: 2, unread: 1 });
  assert.equal(activity.size, 1);
});
