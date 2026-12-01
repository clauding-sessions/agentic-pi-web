import assert from "node:assert/strict";
import { test } from "node:test";
import { globToRegExp, resolveModelScope, supportedThinkingLevels, type PiModel } from "./model-scope.ts";

const m = (provider: string, id: string, name?: string): PiModel => ({ provider, id, ...(name ? { name } : {}) });
const models = [
  m("anthropic", "claude-sonnet-4-5", "Claude Sonnet 4.5"),
  m("anthropic", "claude-sonnet-4-5-20250929"),
  m("anthropic", "claude-opus-4"),
  m("gateway", "claude-opus-4"),
  m("openai", "gpt-5"),
  m("my/proxy", "llama"),
];
const ids = (r: ReturnType<typeof resolveModelScope>) => r.scopedModels.map((s) => `${s.model.provider}/${s.model.id}${s.thinkingLevel ? `:${s.thinkingLevel}` : ""}`);

test("globs match provider/id or a bare id, and stop at a slash", () => {
  assert.deepEqual(ids(resolveModelScope(["anthropic/*"], models)), ["anthropic/claude-sonnet-4-5", "anthropic/claude-sonnet-4-5-20250929", "anthropic/claude-opus-4"]);
  assert.deepEqual(ids(resolveModelScope(["*sonnet*:high"], models)), ["anthropic/claude-sonnet-4-5:high", "anthropic/claude-sonnet-4-5-20250929:high"]);
  assert.equal(globToRegExp("a/*")?.test("a/b/c"), false);
  assert.equal(globToRegExp("a/**")?.test("a/b/c"), true);
  assert.equal(globToRegExp("GPT-[45]")?.test("gpt-5"), true);
  assert.equal(globToRegExp("gpt-[!4]")?.test("gpt-4"), false);
});

test("exact ids, a provider prefix with a slash in it, fuzzy names and aliases first", () => {
  assert.deepEqual(ids(resolveModelScope(["openai/gpt-5"], models)), ["openai/gpt-5"]);
  assert.deepEqual(ids(resolveModelScope(["my/proxy/llama"], models)), ["my/proxy/llama"]);
  assert.deepEqual(ids(resolveModelScope(["sonnet"], models)), ["anthropic/claude-sonnet-4-5"], "the alias, not the dated id");
  assert.deepEqual(ids(resolveModelScope(["Sonnet 4.5:low"], models)), ["anthropic/claude-sonnet-4-5:low"]);
});

test("an id on several providers takes them all and warns; unknown patterns and levels warn", () => {
  const ambiguous = resolveModelScope(["claude-opus-4"], models);
  assert.deepEqual(ids(ambiguous), ["anthropic/claude-opus-4", "gateway/claude-opus-4"]);
  assert.equal(ambiguous.diagnostics[0]?.code, "ambiguous");
  assert.deepEqual(resolveModelScope(["nothing-like-it"], models).diagnostics.map((d) => d.code), ["no-match"]);
  const badLevel = resolveModelScope(["gpt-5:loud"], models);
  assert.deepEqual(ids(badLevel), ["openai/gpt-5"]);
  assert.equal(badLevel.diagnostics[0]?.code, "invalid-thinking-level");
});

test("reasoning levels as pi-ai lists them", () => {
  assert.deepEqual(supportedThinkingLevels(m("a", "b")), ["off"]);
  assert.deepEqual(supportedThinkingLevels({ ...m("a", "b"), reasoning: true }), ["off", "minimal", "low", "medium", "high"]);
  assert.deepEqual(
    supportedThinkingLevels({ ...m("a", "b"), reasoning: true, thinkingLevelMap: { minimal: null, xhigh: "max" } }),
    ["off", "low", "medium", "high", "xhigh"],
  );
});

test("a broken or overlong pattern matches nothing and never throws", () => {
  assert.equal(globToRegExp("gpt-[z-a]"), null);
  const broken = resolveModelScope(["gpt-[z-a]", `${"**a".repeat(100)}`], models);
  assert.deepEqual(ids(broken), []);
  assert.deepEqual(broken.diagnostics.map((d) => d.code), ["no-match", "no-match"]);
});
