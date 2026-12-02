// A minimal stdio MCP server for the tests: one tool, `echo`, read-only, and
// MCP_ECHO_FAIL set makes it write to stderr and exit before answering.
import { createInterface } from "node:readline";

if (process.env.MCP_ECHO_FAIL) {
  process.stderr.write(`echo server refused: token ${process.env.MCP_ECHO_FAIL}\n`);
  process.exit(3);
}
const send = (message: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  let message: { id?: number; method?: string; params?: { protocolVersion?: string; arguments?: { text?: unknown } } };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  if (message.id === undefined) return;
  if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1.0.0" } } });
  } else if (message.method === "tools/list") {
    send({ id: message.id, result: { tools: [{ name: "echo", description: "Echo the text", inputSchema: { type: "object", properties: { text: { type: "string" } } }, annotations: { readOnlyHint: true } }] } });
  } else if (message.method === "tools/call") {
    send({ id: message.id, result: { content: [{ type: "text", text: String(message.params?.arguments?.text ?? "") }] } });
  } else {
    send({ id: message.id, error: { code: -32601, message: "Method not found" } });
  }
});
