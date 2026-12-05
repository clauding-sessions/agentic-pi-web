// The PC's own model login in the remote E2E test: a mock model on the PC
// (127.0.0.1:<port>), written into the PC user's ~/.pi/agent under a provider
// of its own ("pc"), so an answer shows which side's model gave it.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { startMockLlm } from "../../packages/pi-rpc/src/testing/mock-llm.ts";
import { replies } from "./replies.ts";

const llm = await startMockLlm({ reply: replies("pc"), delayMs: 400 });
const agent = join(homedir(), ".pi", "agent");
mkdirSync(agent, { recursive: true });
const model = { id: "pc-1", input: ["text"], contextWindow: 100_000, maxTokens: 1_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { pc: { baseUrl: llm.baseUrl, api: "openai-completions", apiKey: "pc-key", models: [model] } } }));
writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "pc", defaultModel: "pc-1", retry: { baseDelayMs: 50 } }));
process.stdout.write(`ready ${llm.baseUrl}\n`);
