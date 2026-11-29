// Seeds a throwaway pi agent directory with showcase sessions and a model
// catalog, so Pi Web renders a realistic workspace without any LLM or key.
// Used by scripts/design-preview/capture.mjs; nothing here talks to a model.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PROVIDER = "gateway";
const MODEL = "claude-opus-5-5";

function usage(input, output, cacheRead, cost) {
  return {
    input, output, cacheRead, cacheWrite: 0, totalTokens: input + output + cacheRead,
    cost: { input: cost * 0.7, output: cost * 0.3, cacheRead: 0, cacheWrite: 0, total: cost },
  };
}

const ANSWER = `## How a message reaches the agent

**pi-web** is a Next.js UI for the pi coding agent. It reads session files straight from disk and runs \`AgentSession\` in-process, streaming every event to the browser over SSE.

1. **Sidebar** calls \`GET /api/sessions\`, which parses the \`.jsonl\` files.
2. **Sending** posts to \`/api/agent/new\` or \`/api/agent/[id]\`.
3. **The wrapper** forwards the command to the pi SDK and subscribes to its events.
4. **ChatWindow** renders the stream with \`MessageView\`.

| File | Role |
| --- | --- |
| \`lib/rpc-manager.ts\` | Session registry and lifecycle |
| \`lib/session-reader.ts\` | Reads \`.jsonl\` files, builds context trees |
| \`components/ChatWindow.tsx\` | Streaming, branching, compaction |

\`\`\`ts
export async function GET(req: Request) {
  const sessions = await listSessions();
  return Response.json({ sessions });
}
\`\`\`

> Tip: \`globalThis.__piSessions\` survives hot reloads, a plain module-level \`Map\` does not.

All **9 tests** pass.`;

export function seedAgentDir(agentDir, projectDir) {
  rmSync(agentDir, { recursive: true, force: true });
  const sessionDir = join(agentDir, "sessions", "design-preview");
  mkdirSync(sessionDir, { recursive: true });

  // A custom provider with placeholder credentials: it is listed, never called.
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      [PROVIDER]: {
        name: "Model Gateway",
        baseUrl: "https://llm-gateway.invalid",
        api: "anthropic-messages",
        apiKey: "design-preview-placeholder",
        models: [
          { id: MODEL, name: "Claude Opus 5.5", reasoning: true, input: ["text", "image"], contextWindow: 1000000, maxTokens: 128000, cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } },
          { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", reasoning: true, input: ["text", "image"], contextWindow: 1000000, maxTokens: 64000, cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } },
        ],
      },
    },
  }, null, 2));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: PROVIDER, defaultModel: MODEL, defaultThinkingLevel: "medium" }, null, 2));

  let clock = Date.parse("2026-11-29T09:12:00.000Z");
  const stamp = () => new Date((clock += 7000)).toISOString();
  const message = (id, parentId, role, content, extra = {}) => ({ type: "message", id, parentId, timestamp: stamp(), message: { role, content, timestamp: clock, ...extra } });
  const assistant = (id, parentId, content, u) => message(id, parentId, "assistant", content, {
    provider: PROVIDER, model: MODEL, api: "anthropic-messages", usage: u,
    stopReason: content.some((c) => c.type === "toolCall") ? "toolUse" : "stop",
  });
  const result = (id, parentId, callId, toolName, text) => message(id, parentId, "toolResult", [{ type: "text", text }], { toolCallId: callId, toolName, isError: false });

  const write = (id, name, entries, minutesAgo) => {
    const timestamp = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const header = { type: "session", version: 3, id, timestamp, cwd: projectDir };
    const info = { type: "session_info", id: `${id}-info`, parentId: null, timestamp, name };
    writeFileSync(join(sessionDir, `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`),
      [header, info, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  };

  write("design-tour", "Codebase tour: request flow", [
    message("u1", null, "user", "Give me a short tour of how a message travels from the browser to the agent."),
    assistant("a1", "u1", [
      { type: "thinking", thinking: "The user wants the request flow. I should read the API route and the session reader first, then summarise in a few steps." },
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "app/api/sessions/route.ts" } },
      { type: "toolCall", id: "t2", name: "read", arguments: { path: "lib/session-reader.ts" } },
    ], usage(8200, 140, 0, 0.0262)),
    result("r1", "a1", "t1", "read", "export async function GET() { /* … */ }"),
    result("r2", "r1", "t2", "read", "export function defaultSessionsDir() { /* … */ }"),
    assistant("a2", "r2", [
      { type: "toolCall", id: "t3", name: "bash", arguments: { command: "npm test -- --test-name-pattern=session" } },
    ], usage(9100, 60, 8000, 0.0051)),
    result("r3", "a2", "t3", "bash", "✔ session reader parses headers (3ms)\n✔ lists sessions by project (5ms)\nℹ tests 9  pass 9  fail 0"),
    assistant("a3", "r3", [
      { type: "toolCall", id: "t4", name: "edit", arguments: { path: "docs/flow.md", edits: [{ oldText: "TODO", newText: "Browser → API → AgentSession → SSE" }] } },
    ], usage(9800, 90, 9000, 0.0048)),
    result("r4", "a3", "t4", "edit", "Successfully replaced 1 block in docs/flow.md."),
    assistant("a4", "r4", [
      { type: "thinking", thinking: "I have everything I need. Keep it compact: steps, a table of files and one code sample." },
      { type: "text", text: ANSWER },
    ], usage(10400, 520, 9600, 0.0281)),
  ], 2);

  const short = (id, name, prompt, reply, minutesAgo) => write(id, name, [
    message("u1", null, "user", prompt),
    assistant("a1", "u1", [{ type: "text", text: reply }], usage(3000, 40, 0, 0.004)),
  ], minutesAgo);
  short("design-theme", "Refine the warm dark theme", "Make the sidebar a little calmer.", "Done: section labels use sentence case and the meta line only shows on hover.", 25);
  short("design-tests", "Fix flaky terminal test", "The terminal test fails every few runs.", "It raced the resize observer; it now waits for the first fit.", 60 * 5);
  short("design-notes", "Draft release notes v0.21", "Draft release notes for v0.21.", "Here is a first draft.", 60 * 30);

  return { sessionId: "design-tour" };
}
