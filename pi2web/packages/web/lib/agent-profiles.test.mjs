import assert from "node:assert/strict";
import test from "node:test";

import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { editableProfile: editable, profileModelBase: base, isChatOnlyProfile, newProfileName, newProfilePath, profileModelChoice } = await jiti.import("./agent-profiles.ts");

test("editor draft preserves named and empty selections independently of activation", () => {
  for (const skills of [["review", "audit"], []]) {
    const draft = editable({ name: "reviewer", tools: [], loadSkills: false, skills });
    assert.equal(draft.loadSkills, false);
    assert.deepEqual(Array.from(draft.skills ?? ["LOST"]), skills);
    draft.skills.push("new");
    assert.notEqual(draft.skills.length, skills.length);
  }
  for (const extensions of [["codegraph"], []]) {
    const draft = editable({ name: "reviewer", tools: [], loadExtensions: true, extensions });
    assert.deepEqual(Array.from(draft.extensions ?? ["LOST"]), extensions);
  }
});

test("draft backfills MCP as off and keeps an explicit choice", () => {
  assert.equal(editable({ name: "legacy", tools: [], loadSkills: false, loadExtensions: false }).mcp, "off");
  for (const mcp of ["on", "off"]) {
    assert.equal(editable({ name: "reviewer", tools: [], loadSkills: false, loadExtensions: false, mcp }).mcp, mcp);
  }
});

test("draft backfills code mode for legacy profiles and keeps an explicit choice", () => {
  // Profiles written before the setting existed have no value: code mode stays disabled.
  assert.equal(editable({ name: "legacy", tools: [], loadSkills: false, loadExtensions: false }).codemode, "off");
  // An explicit choice survives the draft, so duplicating a profile keeps it too.
  for (const codemode of ["on", "off", "inherit"]) {
    const draft = editable({ name: "reviewer", tools: [], loadSkills: false, loadExtensions: false, codemode });
    assert.equal(draft.codemode, codemode);
  }
});

test("a profile model's pi :level suffix names its base model; a listed colon id matches whole", () => {
  const listed = new Set(["openai/gpt-5", "ollama/qwen3:8b", "local/tuned:high"]);
  const isListed = (reference) => listed.has(reference);
  assert.equal(base("openai/gpt-5:high", isListed), "openai/gpt-5");
  assert.equal(base("openai/gpt-5", isListed), "openai/gpt-5");
  assert.equal(base("ollama/qwen3:8b", isListed), "ollama/qwen3:8b");
  assert.equal(base("local/tuned:high", isListed), "local/tuned:high");
  assert.equal(base("openai/gpt-5:turbo", isListed), "openai/gpt-5:turbo");
  assert.equal(base("openai/gpt-5:", isListed), "openai/gpt-5:");
});

test("a new profile takes the first free custom-agent name and is written under its scope", () => {
  assert.equal(newProfileName([]), "custom-agent");
  assert.equal(newProfileName([{ name: "custom-agent" }, { name: "custom-agent-2" }]), "custom-agent-3");
  assert.equal(newProfilePath("global", "reviewer"), "~/.pi/agent/agents/reviewer.md");
  assert.equal(newProfilePath("project", ""), "./.pi/agents/....md");
});

test("a model reference splits at its first slash; one without a provider is a bare id", () => {
  assert.deepEqual(profileModelChoice("openai/gpt-5"), { provider: "openai", modelId: "gpt-5" });
  assert.deepEqual(profileModelChoice("openrouter/meta/llama"), { provider: "openrouter", modelId: "meta/llama" });
  assert.deepEqual(profileModelChoice("gpt-5"), { provider: "", modelId: "gpt-5" });
});

test("a profile without tools, skills or extensions is chat only", () => {
  assert.equal(isChatOnlyProfile({ tools: [], loadSkills: false, loadExtensions: false }), true);
  assert.equal(isChatOnlyProfile({ tools: ["read"], loadSkills: false, loadExtensions: false }), false);
  assert.equal(isChatOnlyProfile({ tools: [], loadSkills: true, loadExtensions: false }), false);
});
