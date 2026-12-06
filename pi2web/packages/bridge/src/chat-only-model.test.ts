// The Chat-only session's warning about a model only an extension provides (T7.4/5).
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatOnlyModelNotice } from "./chat-only-model.ts";
import type { ExtensionContext, ModelView } from "./pi-api.ts";

const model = (provider: string, id: string) => ({ provider, id }) as ModelView;
const known = new Set(["mock/mock-1"]);

function ctx(wanted: { provider: string; modelId: string } | null, current?: ModelView) {
  return {
    sessionManager: { buildSessionContext: () => ({ messages: [], model: wanted }) },
    modelRegistry: { find: (provider: string, id: string) => (known.has(`${provider}/${id}`) ? model(provider, id) : undefined) },
    model: current,
  } as unknown as Pick<ExtensionContext, "sessionManager" | "modelRegistry" | "model">;
}

test("a recorded model pi does not know is named with the model pi took instead", () => {
  assert.equal(
    chatOnlyModelNotice(ctx({ provider: "ext", modelId: "e-1" }, model("mock", "mock-1"))),
    "ext/e-1 is provided by an extension, and Chat only loads no extensions. This chat uses mock/mock-1 instead. Choose another model or tool preset.",
  );
});

test("without a usable model in its place the warning names none", () => {
  assert.equal(
    chatOnlyModelNotice(ctx({ provider: "ext", modelId: "e-1" }, model("unknown", "unknown"))),
    "ext/e-1 is provided by an extension, and Chat only loads no extensions. Choose another model or tool preset.",
  );
});

test("a known or missing recorded model gives no warning", () => {
  assert.equal(chatOnlyModelNotice(ctx({ provider: "mock", modelId: "mock-1" }, model("mock", "mock-1"))), undefined);
  assert.equal(chatOnlyModelNotice(ctx(null)), undefined);
});
