import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// The copy's name starts from the title the sidebar row shows for its source.
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, alias: { "@": process.cwd() } });
const { sessionDisplayTitle } = await jiti.import("@pi2web/shared/session-fork-name");
const { sessionRowTitle } = await jiti.import("../components/SessionTree.tsx");

test("the source's title follows the sidebar row's rule", () => {
  const row = (id, rest) => ({ id, path: "", cwd: "", created: "", modified: "", messageCount: 1, firstMessage: "(no messages)", ...rest });
  const skill = '<skill name="review" location="/skills/review/SKILL.md">\nReferences are relative to /skills/review.\n\nbody\n</skill>\n\nthe diff';
  for (const session of [
    row("a", { name: "Named" }),
    row("b", { firstMessage: "first question" }),
    row("c", { firstMessage: skill }),
    row("d", {}),
    row("abcdefghijklmnop", { firstMessage: "" }),
  ]) {
    assert.equal(sessionDisplayTitle(session), sessionRowTitle(session));
  }
});
