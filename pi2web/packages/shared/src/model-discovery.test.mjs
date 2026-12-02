// Taken over from Pi Web (lib/model-discovery.test.mjs): the URL and list parsing.
// What pi resolves for a provider (key, endpoint) and the route are tested in
// modules/settings (models-config.test.ts, models-settings.integration.test.ts).
import assert from "node:assert/strict";
import test from "node:test";

const { buildModelsListUrl, parseDiscoveredModels } = await import("./model-discovery.ts");

test("builds protocol-appropriate model list URLs", () => {
  assert.equal(buildModelsListUrl("https://api.example.com/v1/", "openai-completions").toString(), "https://api.example.com/v1/models");
  assert.equal(buildModelsListUrl("https://api.anthropic.com", "anthropic-messages").toString(), "https://api.anthropic.com/v1/models?limit=1000");
  assert.equal(buildModelsListUrl("https://generativelanguage.googleapis.com", "google-generative-ai").toString(), "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000");
  assert.equal(buildModelsListUrl("https://api.example.com/custom/models", "openai-responses").toString(), "https://api.example.com/custom/models");
});

test("keeps a Google base URL's own pre-release version segment", () => {
  // pi sends Google requests to the base URL as given (apiVersion ""),
  // so the list is under that version too, never a second one appended to it.
  assert.equal(buildModelsListUrl("https://generativelanguage.googleapis.com/v1alpha", "google-generative-ai").toString(), "https://generativelanguage.googleapis.com/v1alpha/models?pageSize=1000");
  assert.equal(buildModelsListUrl("https://gateway.example.com/google/v1beta1/", "google-generative-ai").toString(), "https://gateway.example.com/google/v1beta1/models?pageSize=1000");
  assert.equal(buildModelsListUrl("https://generativelanguage.googleapis.com/v1", "google-generative-ai").toString(), "https://generativelanguage.googleapis.com/v1/models?pageSize=1000");
  // Anthropic's SDK requests `${baseURL}/v1/messages`, so its list is under `/v1` too.
  assert.equal(buildModelsListUrl("https://gateway.example.com/anthropic/v2alpha", "anthropic-messages").toString(), "https://gateway.example.com/anthropic/v2alpha/v1/models?limit=1000");
});

test("parses OpenAI, Anthropic, Google, and string model lists", () => {
  assert.deepEqual(parseDiscoveredModels({ data: [{ id: "gpt-5" }, { id: "claude", display_name: "Claude" }] }), [
    { id: "claude", name: "Claude" },
    { id: "gpt-5" },
  ]);
  assert.deepEqual(parseDiscoveredModels({ models: [{ name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro" }] }), [
    { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
  ]);
  assert.deepEqual(parseDiscoveredModels(["zeta", "alpha", "alpha"]), [
    { id: "alpha" },
    { id: "zeta" },
  ]);
});

test("keeps capability metadata a gateway publishes (#856)", () => {
  assert.deepEqual(parseDiscoveredModels({
    data: [{
      id: "glm-5.3",
      object: "model",
      context_length: 1000000,
      max_output_tokens: 64000,
      supports_reasoning: true,
      default_effort: "high",
      can_disable_thinking: true,
      supported_efforts: ["low", "high", "max"],
    }],
  }), [{
    id: "glm-5.3",
    reasoning: true,
    // Unadvertised levels are unsupported; max is offered only when mapped.
    thinkingLevelMap: { minimal: null, medium: null, xhigh: null, max: "max" },
    contextWindow: 1000000,
    maxTokens: 64000,
  }]);
  assert.deepEqual(parseDiscoveredModels({
    models: [{
      name: "models/gemini-2.5-pro",
      displayName: "Gemini 2.5 Pro",
      inputTokenLimit: 1048576,
      outputTokenLimit: "65536",
      thinking: true,
    }],
  }), [{ id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", reasoning: true, contextWindow: 1048576, maxTokens: 65536 }]);
});

test("reads reasoning levels and input modalities from a gateway's own field names", () => {
  assert.deepEqual(parseDiscoveredModels({
    object: "list",
    data: [{
      id: "idealab-team/bailian/deepseek-v4.1-flash-1017",
      display_name: "DeepSeek V4.1 Flash 1017",
      max_input_tokens: 1048576,
      max_output_tokens: 384000,
      modalities: { input: ["text", "image"] },
      reasoning: true,
      reasoning_levels: ["none", "low", "high", "max"],
      supported_reasoning_levels: [{ effort: "none" }, { effort: "low" }, { effort: "high" }, { effort: "max" }],
    }],
  }), [{
    id: "idealab-team/bailian/deepseek-v4.1-flash-1017",
    name: "DeepSeek V4.1 Flash 1017",
    reasoning: true,
    // `none` is an effort string, not pi's disabled thinking, so `off` stays unmapped.
    thinkingLevelMap: { minimal: null, medium: null, xhigh: null, max: "max" },
    input: ["text", "image"],
    contextWindow: 1048576,
    maxTokens: 384000,
  }]);
});

test("reads input_modalities and a nested effort list (#1791)", () => {
  assert.deepEqual(parseDiscoveredModels({
    object: "list",
    data: [{
      context_length: 1000000,
      context_window: 1000000,
      created: 0,
      effort: { default_level: "high", supported_levels: ["low", "high", "max"] },
      id: "deepseek-v4.1-flash-1017",
      input_modalities: ["text", "image"],
      max_input_tokens: 1000000,
      max_output_tokens: 384000,
      object: "model",
      supports_reasoning: true,
    }, {
      effort: { default_level: "high", supported_levels: ["low", "medium", "high"] },
      id: "mistral-large-4",
      input_modalities: ["text"],
      supports_reasoning: true,
    }],
  }), [{
    id: "deepseek-v4.1-flash-1017",
    reasoning: true,
    thinkingLevelMap: { minimal: null, medium: null, xhigh: null, max: "max" },
    input: ["text", "image"],
    contextWindow: 1000000,
    maxTokens: 384000,
  }, {
    id: "mistral-large-4",
    reasoning: true,
    thinkingLevelMap: { minimal: null, xhigh: null, max: null },
    input: ["text"],
  }]);
});

test("reads OpenRouter's architecture.input_modalities", () => {
  assert.deepEqual(parseDiscoveredModels({
    data: [{
      id: "openai/gpt-5",
      name: "OpenAI: GPT-5",
      context_length: 400000,
      architecture: { modality: "text+image->text", input_modalities: ["image", "text", "file"], output_modalities: ["text"] },
    }],
  }), [{ id: "openai/gpt-5", name: "OpenAI: GPT-5", input: ["image", "text"], contextWindow: 400000 }]);
});

test("keeps the input modalities pi knows and drops the rest", () => {
  assert.deepEqual(parseDiscoveredModels({
    data: [
      { id: "vision", modalities: { input: ["text", "image", "video", "PDF"] } },
      { id: "image-only", modalities: { input: ["image"] } },
      { id: "bare", input: ["text", "audio"] },
      { id: "unknown-only", modalities: { input: ["audio"] } },
      { id: "not-a-list", modalities: { input: "text" } },
      { id: "string-input", input: "image" },
      { id: "absent" },
    ],
  }), [
    { id: "absent" },
    { id: "bare", input: ["text"] },
    { id: "image-only", input: ["image"] },
    { id: "not-a-list" },
    { id: "string-input" },
    { id: "unknown-only" },
    { id: "vision", input: ["text", "image"] },
  ]);
});

test("takes supported_efforts over reasoning_levels when both are published", () => {
  assert.deepEqual(parseDiscoveredModels({
    data: [{ id: "both", reasoning: true, supported_efforts: ["low"], reasoning_levels: ["low", "max"] }],
  }), [{ id: "both", reasoning: true, thinkingLevelMap: { minimal: null, medium: null, high: null, xhigh: null, max: null } }]);
});

test("leaves a gateway's pricing out", () => {
  // The same names mean different units: Vercel AI Gateway quotes per token,
  // Chutes per million.
  assert.deepEqual(parseDiscoveredModels({
    data: [
      { id: "per-token", pricing: { input: "0.00001", output: "0.00005", input_cache_read: "0.000001" } },
      { id: "per-million", pricing: { prompt: 0.12, completion: 0.37 } },
    ],
  }), [{ id: "per-million" }, { id: "per-token" }]);
});

test("ignores junk and ambiguous capability values (#856)", () => {
  assert.deepEqual(parseDiscoveredModels({
    data: [
      { id: "junk", context_length: 0, max_output_tokens: "abc", supports_reasoning: "yes", supported_efforts: ["high"] },
      // max_tokens means either limit depending on the gateway.
      { id: "ambiguous", max_tokens: 8192, contextWindow: 12.5 },
      { id: "efforts-only", supports_reasoning: true, supported_efforts: ["none", 3] },
      { id: "empty-efforts", reasoning: true, supported_efforts: [] },
    ],
  }), [
    { id: "ambiguous" },
    { id: "efforts-only", reasoning: true },
    { id: "empty-efforts", reasoning: true },
    { id: "junk" },
  ]);
});
