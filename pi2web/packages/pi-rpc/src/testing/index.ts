import { fileURLToPath } from "node:url";

export { startMockLlm, writeMockAgentDir, type MockLlm, type MockLlmOptions, type MockToolCalls } from "./mock-llm.ts";

/** Path of the fake pi script; run it with `process.execPath`. */
export const FAKE_PI = fileURLToPath(new URL("./fake-pi.ts", import.meta.url));
export const UI_EXTENSION = fileURLToPath(new URL("./ui-extension.ts", import.meta.url));
