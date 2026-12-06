import assert from "node:assert/strict";
import { test } from "node:test";
import { subagentSelectors } from "./subagent-tools.ts";

const snapshot = { version: 1, appendSystemPrompt: [], tools: ["read"], loadSkills: false, loadExtensions: true };
const custom = (customType: string, data: unknown) => ({ type: "custom", customType, data });

test("`ext:` selectors come from a subagent's entry or a workflow agent's first run entry (T9.3/3)", () => {
  assert.deepEqual(subagentSelectors([custom("pi-web:subagent", { version: 1, parentSessionId: "p", resourceSnapshot: { ...snapshot, extensionTools: ["ext:a"] } })]), { granted: ["ext:a"], denied: [] });
  const run = (selectors: string[]) => custom("pi-web:workflow-run", { version: 1, workflowId: "wf", resourceSnapshot: { ...snapshot, extensionToolSelectors: selectors, disallowedExtensionToolSelectors: ["ext:a/rm"] } });
  assert.deepEqual(subagentSelectors([run(["ext:a"]), run(["ext:b"])]), { granted: ["ext:a"], denied: ["ext:a/rm"] }, "the first run entry decides");
  assert.equal(subagentSelectors([custom("pi-web:workflow-run", { version: 1, workflowId: "wf", resourceSnapshot: snapshot })]), undefined, "no selectors: nothing to narrow");
  assert.equal(subagentSelectors([custom("other", {})]), undefined);
});
