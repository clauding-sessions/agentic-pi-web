// [agentic-fork] Prepares an agent directory for the P3a E2E (e2e/workflows/agents.mjs): a faux model
// provider (no network, no key), two agent profiles and subagents switched on. Prints the path:
//   PI_CODING_AGENT_DIR=$(node e2e/workflows/agents-setup.mjs) npm run dev
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = join(mkdtempSync(join(tmpdir(), "pi-web-e2e-agents-")), "agent");
mkdirSync(join(agentDir, "extensions"), { recursive: true });
mkdirSync(join(agentDir, "agents"), { recursive: true });
writeFileSync(join(agentDir, "extensions", "e2e-faux.ts"), `import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";

// Every call answers after a short pause, so the E2E can watch a run live.
const core = globalThis.__e2eFauxCore ??= createFauxCore({ api: "e2e-faux-api", provider: "e2e-faux", models: [{ id: "steady" }, { id: "quick" }], tokensPerSecond: 200 });
const answer = async (context) => {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const last = [...context.messages].reverse().find((message) => message.role === "user");
  const text = typeof last?.content === "string" ? last.content : (last?.content ?? []).map((block) => block.text ?? "").join("");
  return fauxAssistantMessage([fauxText("FAUX ANSWER: " + text.slice(0, 80))]);
};
core.setResponses(Array.from({ length: 500 }, () => answer));

export default function (pi) {
  const model = (id) => ({ id, name: "E2E " + id, reasoning: false, input: ["text"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 });
  pi.registerProvider("e2e-faux", { baseUrl: "http://127.0.0.1:9", apiKey: "dummy", api: core.api, streamSimple: core.streamSimple, models: [model("steady"), model("quick")] });
}
`);
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "e2e-faux", defaultModel: "steady", retry: { enabled: false } }));
writeFileSync(join(agentDir, "agents", "settings.json"), JSON.stringify({ builtInEnabled: true }));
writeFileSync(join(agentDir, "agents", "researcher.md"), "---\ndescription: Finds things out\ntools: read, grep, find, ls\nload_extensions: true\nextensions: e2e-faux\nmodel: e2e-faux/steady\ncolor: \"#2f80ed\"\n---\nYou research carefully.\n");
writeFileSync(join(agentDir, "agents", "reviewer.md"), "---\ndescription: Reviews the result\ntools: read\nmodel: e2e-faux/quick\ncolor: \"#27ae60\"\n---\nYou review strictly.\n");
process.stdout.write(agentDir);
