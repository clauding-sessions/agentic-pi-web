// [agentic-fork] Prepares an agent directory for the P3a and P3b E2E (e2e/workflows/agents.mjs, builder.mjs): a faux model
// provider (no network, no key), two agent profiles and subagents switched on. Prints the path:
//   PI_CODING_AGENT_DIR=$(node e2e/workflows/agents-setup.mjs) npm run dev
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = join(mkdtempSync(join(tmpdir(), "pi-web-e2e-agents-")), "agent");
mkdirSync(join(agentDir, "extensions"), { recursive: true });
mkdirSync(join(agentDir, "agents"), { recursive: true });
writeFileSync(join(agentDir, "extensions", "e2e-faux.ts"), `import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

// Every call answers after a short pause, so the E2E can watch a run live.
const core = globalThis.__e2eFauxCore ??= createFauxCore({ api: "e2e-faux-api", provider: "e2e-faux", models: [{ id: "steady" }, { id: "quick" }], tokensPerSecond: 200 });
const textOf = (message) => typeof message?.content === "string" ? message.content : (message?.content ?? []).map((block) => block.text ?? "").join("");
// The builder (P3b E2E, e2e/workflows/builder.mjs): its session's prompt carries the builder skill.
const isBuilder = (context) => context.messages.some((message) => message.role === "system" && (textOf(message) + Object.values(message.sections ?? {}).join("")).includes("Building Pi Web workflows"));
const greeting = {
  summary: "A manual start, a Greeting field and a Done step.",
  workflow: {
    nodes: [
      { name: "Start", type: "pi.manualTrigger" },
      { name: "Greeting", type: "core.set", parameters: { mode: "manual", assignments: { assignments: [{ id: "a1", name: "greeting", value: "Hello", type: "string" }] } } },
      { name: "Done", type: "core.noOp" },
    ],
    connections: {
      Start: { main: [[{ node: "Greeting", type: "main", index: 0 }]] },
      Greeting: { main: [[{ node: "Done", type: "main", index: 0 }]] },
    },
  },
};
const builderStep = (context) => {
  const messages = context.messages;
  let lastUser = messages.length - 1;
  while (lastUser >= 0 && messages[lastUser].role !== "user") lastUser -= 1;
  const prompt = textOf(messages[lastUser]).toLowerCase();
  const done = messages.slice(lastUser + 1).filter((message) => message.role === "toolResult").length;
  const script = /greeting|conflict|again/.test(prompt)
    ? [["workflow_get", {}], ["workflow_propose", greeting], ...(/again/.test(prompt) ? [] : [["workflow_test_run", () => ({ proposalId: /"proposalId":\\s*"([^"]+)"/.exec(messages.filter((message) => message.role === "toolResult").map(textOf).join("\\n"))?.[1] ?? "" })]])]
    : [];
  if (done < script.length) {
    const [name, args] = script[done];
    return fauxAssistantMessage([fauxToolCall(name, typeof args === "function" ? args() : args)], { stopReason: "toolUse" });
  }
  return fauxAssistantMessage([fauxText(script.length ? "BUILDER DONE: the proposal is on the canvas." : "BUILDER: tell me what to build.")]);
};
const answer = async (context) => {
  await new Promise((resolve) => setTimeout(resolve, isBuilder(context) ? 300 : 1500));
  if (isBuilder(context)) return builderStep(context);
  const last = [...context.messages].reverse().find((message) => message.role === "user");
  return fauxAssistantMessage([fauxText("FAUX ANSWER: " + textOf(last).slice(0, 80))]);
};
core.setResponses(Array.from({ length: 2000 }, () => answer));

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
