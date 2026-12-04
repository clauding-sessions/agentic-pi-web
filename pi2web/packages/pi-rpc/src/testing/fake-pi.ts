// A stand-in for `pi --mode rpc` in unit tests. Each command type triggers one
// scripted behavior; see client.test.ts.
import { JsonlDecoder, encodeRecord } from "../jsonl.ts";

const out = (record: unknown) => process.stdout.write(encodeRecord(record));
const respond = (id: unknown, command: string, data?: unknown) =>
  out({ type: "response", id, command, success: true, data });
const waiting = new Map<string, (answer: Record<string, unknown>) => void>();
let compacting = false;
const modes = { steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" };
// `fork` switches the process to a copy, as pi does.
let sessionId = "fake";
let copies = 0;
// `--ask-at-start`: an extension's session_start asks a dialog, and pi reads no command until then.
let askAtStart = process.argv.includes("--ask-at-start") ? "plain" : process.argv.includes("--ask-at-start-timeout") ? "timeout" : undefined;

function handle(command: Record<string, unknown>): void {
  const { id, type } = command;
  switch (type) {
    case "get_state":
      if (askAtStart) {
        const timeout = askAtStart === "timeout" ? 200 : undefined;
        askAtStart = undefined;
        out({ type: "extension_ui_request", id: "start-1", method: "confirm", title: "Trust this folder?", message: "x", timeout });
        if (timeout) setTimeout(() => handle(command), timeout);
        return;
      }
      respond(id, "get_state", {
        sessionId,
        isStreaming: false,
        isCompacting: false,
        messageCount: 0,
        pendingMessageCount: 0,
        extra: "kept",
        ...modes,
      });
      return;
    case "get_available_models":
      respond(id, "get_available_models", {
        models: [
          { id: "fast-1", name: "Fast", provider: "zeta", reasoning: false, input: ["text"] },
          { id: "deep-2", name: "Deep", provider: "alpha", reasoning: true, input: ["text", "image"] },
        ],
      });
      return;
    case "set_model":
      if (command.modelId === "missing") out({ type: "response", id, command: "set_model", success: false, error: "Model not found: x/missing" });
      else respond(id, "set_model", { id: command.modelId, provider: command.provider });
      return;
    case "set_thinking_level":
      respond(id, "set_thinking_level");
      return;
    case "get_session_stats":
      respond(id, "get_session_stats", { tokens: { total: 12 }, cost: 0.5, contextUsage: { tokens: 12, contextWindow: 1000, percent: 1.2 } });
      return;
    case "set_steering_mode":
    case "set_follow_up_mode":
      modes[type === "set_steering_mode" ? "steeringMode" : "followUpMode"] = String(command.mode);
      respond(id, type);
      return;
    case "get_commands":
      respond(id, "get_commands", { commands: [{ name: "fake-cmd", source: "extension" }] });
      return;
    case "prompt":
      if (compacting) {
        out({ type: "response", id, command: "prompt", success: false, error: "Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry." });
        return;
      }
      if (command.message === "refuse me") {
        out({ type: "response", id, command: "prompt", success: false, error: "No model selected" });
        return;
      }
      if (Array.isArray(command.records)) {
        // A scripted run: the answer and its events in one chunk, as a fast pi writes them.
        const answer = { type: "response", id, command: "prompt", success: true, data: command.answer ?? { disposition: "started" } };
        process.stdout.write([answer, ...command.records].map((r) => encodeRecord(r)).join(""));
        return;
      }
      if (command.answer === "echo") {
        // What reached pi, for tests of what the server sends.
        respond(id, "prompt", { disposition: "queued", message: command.message });
        return;
      }
      respond(id, "prompt", { disposition: "started" });
      out({ type: "agent_start" });
      out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "a b" } });
      out({ type: "agent_settled", aborted: false });
      return;
    case "hold":
      // A run that keeps going until "release".
      respond(id, "hold", { disposition: "started" });
      out({ type: "agent_start" });
      return;
    case "hold_late":
      // As "hold", with agent_start well after the answer, as a slow pi sends it.
      respond(id, "hold_late", { disposition: "started" });
      setTimeout(() => out({ type: "agent_start" }), 500);
      return;
    case "release":
      respond(id, "release");
      out({ type: "agent_settled", aborted: false });
      return;
    case "fail":
      out({ type: "response", id, command: "fail", success: false, error: "nope" });
      return;
    case "ask":
      waiting.set("ui-1", (answer) => respond(id, "ask", answer));
      out({ type: "extension_ui_request", id: "ui-1", method: "select", title: "Pick", options: ["A", "B"] });
      return;
    case "extension_ui_response":
      waiting.get(String(command.id))?.(command);
      return;
    case "garbage":
      process.stdout.write("not json\n");
      out({ type: "response", command: "parse", success: false, error: "Failed to parse" });
      respond(id, "garbage");
      return;
    case "big":
      respond(id, "big", { text: "x".repeat(4 * 1024 * 1024) });
      return;
    case "script":
      // Writes `records` as pi would, in one chunk; `answer` goes first when given.
      process.stdout.write(
        (command.answer === undefined ? "" : encodeRecord({ type: "response", id, command: "script", success: true, data: command.answer })) +
          (Array.isArray(command.records) ? command.records.map((r) => encodeRecord(r)).join("") : ""),
      );
      return;
    case "fork":
      // entryId "cancel": a session_before_fork handler says no.
      if (command.entryId === "cancel") {
        respond(id, "fork", { cancelled: true });
        return;
      }
      sessionId = `fake-fork-${++copies}`;
      respond(id, "fork", { text: "forked text", cancelled: false });
      return;
    case "get_fork_messages":
      respond(id, "get_fork_messages", { messages: [{ entryId: "e1", text: "first" }, { entryId: "e2", text: "hi" }] });
      return;
    case "bash":
      // Output in two chunks, the result a while later.
      out({ type: "bash_execution_update", id, delta: "a" });
      out({ type: "bash_execution_update", id, delta: "b" });
      setTimeout(() => respond(id, "bash", { output: "ab", exitCode: 0, cancelled: false, truncated: false }), 300);
      return;
    case "compact_hold":
      // A compaction that runs until "compact_release".
      compacting = true;
      respond(id, "compact_hold");
      out({ type: "compaction_start", reason: "manual" });
      return;
    case "compact_release":
      compacting = false;
      respond(id, "compact_release");
      out({ type: "compaction_end", reason: "manual", aborted: false });
      return;
    case "compact":
      out({ type: "compaction_start", reason: "manual" });
      out({ type: "compaction_end", reason: "manual", aborted: false });
      respond(id, "compact", { summary: "short", tokensBefore: 10 });
      return;
    case "clear_queue":
      respond(id, "clear_queue", { steering: ["queued in pi"], followUp: [] });
      return;
    case "abort":
      respond(id, "abort");
      out({ type: "agent_settled", aborted: true });
      return;
    case "quit":
      // As pi ends after an extension's ctx.shutdown(): cleanly, unasked.
      respond(id, "quit");
      process.exit(0);
      return;
    case "crash":
      process.stderr.write("boom\n");
      process.exit(3);
      return;
    case "silent":
      return;
    case "set_session_name":
      // pi writes the name into the session file; the fake keeps no file, so the answer is all there is.
      respond(id, "set_session_name");
      return;
    default:
      out({ type: "response", id, command: String(type), success: false, error: `Unknown command: ${String(type)}` });
  }
}

const decoder = new JsonlDecoder({
  onLine: (line) => handle(JSON.parse(line) as Record<string, unknown>),
  onOverflow: () => {},
  maxLineBytes: 64 * 1024 * 1024,
});
process.stdin.on("data", (chunk: Buffer) => decoder.push(chunk));
// Like pi: stdin EOF starts an orderly shutdown, unless told to hang.
process.stdin.on("end", () => {
  if (!process.argv.includes("--ignore-eof")) process.exit(0);
});
if (process.argv.includes("--ignore-sigterm")) process.on("SIGTERM", () => {});
// Stay alive after stdin closes, like a pi that is still finishing work.
if (process.argv.includes("--ignore-eof")) setInterval(() => {}, 60_000);
// `spawn-child` leaves a grandchild running, like a tool's background command.
if (process.argv.includes("--spawn-child")) {
  const { spawn } = await import("node:child_process");
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  process.stderr.write(`child:${child.pid}\n`);
}
