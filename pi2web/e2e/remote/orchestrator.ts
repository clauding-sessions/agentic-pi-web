// The orchestrator container's program: the whole Pi2Web (src/main.ts) with
// its configuration from the environment, and the orchestrator's mock model as
// its only provider. Its key (P2W_E2E_LLM_KEY) is the one a PC using the
// orchestrator's models must never see.
import { homedir } from "node:os";
import { join } from "node:path";
import { startMockLlm, writeMockAgentDir } from "../../packages/pi-rpc/src/testing/mock-llm.ts";
import { main } from "../../src/main.ts";
import { replies } from "./replies.ts";

const key = process.env.P2W_E2E_LLM_KEY;
if (!key) throw new Error("P2W_E2E_LLM_KEY is not set.");
const llm = await startMockLlm({ reply: replies("orchestrator"), delayMs: 50, apiKey: key });
writeMockAgentDir(join(homedir(), ".pi", "agent"), llm.baseUrl, key);
const env = { ...process.env };
delete env.P2W_E2E_LLM_KEY;
process.exitCode = await main([], env);
await llm.close();
