// A minimal OpenAI-compatible chat completions endpoint, so tests can drive
// the real system pi end to end without network access or API keys.
import { createServer, type IncomingMessage } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

export interface MockLlm {
  baseUrl: string;
  /** Request bodies received, in order. */
  requests: unknown[];
  close(): Promise<void>;
}

/** A reply that calls tools instead of answering with text. */
export interface MockToolCalls {
  toolCalls: { name: string; arguments: Record<string, unknown> }[];
}

export interface MockLlmOptions {
  /** Text pieces streamed as separate deltas, or tool calls. */
  reply?: (request: unknown) => string[] | MockToolCalls;
  /** Delay before each delta, to make runs abortable. */
  delayMs?: number;
  /** An HTTP error status to answer the request with instead, e.g. 503 to make pi retry. */
  fail?: (request: unknown) => number | undefined;
  /** The only key accepted (`Authorization: Bearer …`); other requests get 401 and are not counted. */
  apiKey?: string;
}

export async function startMockLlm(options: MockLlmOptions = {}): Promise<MockLlm> {
  const reply = options.reply ?? (() => ["Hello", " world"]);
  const requests: unknown[] = [];
  let callCount = 0;
  const server = createServer((req, res) => {
    void readJson(req).then(async (body) => {
      if (options.apiKey !== undefined && req.headers.authorization !== `Bearer ${options.apiKey}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid API key", type: "invalid_request_error" } }));
        return;
      }
      requests.push(body);
      const status = options.fail?.(body);
      if (status) {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Service unavailable, try again", type: "server_error" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const base = { id: "mock", object: "chat.completion.chunk", created: 0, model: "mock-1" };
      const send = (chunk: unknown) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      const answer = reply(body);
      if (Array.isArray(answer)) {
        for (const [i, piece] of answer.entries()) {
          if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
          if (res.destroyed) return;
          const delta = i === 0 ? { role: "assistant", content: piece } : { content: piece };
          send({ ...base, choices: [{ index: 0, delta, finish_reason: null }] });
        }
      } else {
        if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
        if (res.destroyed) return;
        const tool_calls = answer.toolCalls.map((call, index) => ({ index, id: `call_${++callCount}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } }));
        send({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls }, finish_reason: null }] });
      }
      send({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: Array.isArray(answer) ? "stop" : "tool_calls" }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Writes an agent dir whose only model is the mock; pass it as `--agent-dir`. */
export function writeMockAgentDir(dir: string, baseUrl: string, apiKey = "mock-key"): void {
  mkdirSync(dir, { recursive: true });
  const models = {
    providers: {
      mock: {
        baseUrl,
        api: "openai-completions",
        apiKey,
        // Prices per million tokens, high enough that a test reply costs a visible amount.
        models: [
          { id: "mock-1", input: ["text", "image"], contextWindow: 100_000, maxTokens: 1_000, cost: { input: 1000, output: 2000, cacheRead: 0, cacheWrite: 0 } },
          { id: "mock-think", name: "Mock Think", reasoning: true, contextWindow: 50_000, maxTokens: 1_000, cost: { input: 1000, output: 2000, cacheRead: 0, cacheWrite: 0 } },
        ],
      },
    },
  };
  writeFileSync(join(dir, "models.json"), JSON.stringify(models));
  // keepRecentTokens: 1 lets /compact summarize even a two-turn test session.
  // A retry after a provider error waits 50 ms, not pi's default 2 s.
  const settings = { defaultProvider: "mock", defaultModel: "mock-1", compaction: { keepRecentTokens: 1 }, retry: { baseDelayMs: 50 } };
  writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}
