// The mock models of the remote E2E test: one on the orchestrator (its own
// sessions, and the PCs that use its models), one on the PC (the PC's own
// login, which stays reachable when the link to the orchestrator drops).
import type { MockToolCalls } from "../../packages/pi-rpc/src/testing/mock-llm.ts";

export type Who = "orchestrator" | "pc";

/** The pieces the PC streams for the delegated task, slowly enough to cut the link in the middle. */
export const PIECES = Array.from({ length: 12 }, (_, i) => `part${i + 1} `);

/** What the sandboxed shell on the PC is asked to do: write in its folder, and outside it. */
export const CHECK_COMMAND = "echo inside > note.txt; echo outside > /home/ubuntu/escape.txt";

// The OpenAI-style request body, read by path.
type Message = { role?: string; content?: unknown };
const lastOf = (request: unknown): Message => ((request as { messages?: Message[] } | undefined)?.messages ?? []).at(-1) ?? {};
const textOf = (message: Message): string => (typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? ""));

export function replies(who: Who): (request: unknown) => string[] | MockToolCalls {
  return (request) => {
    const last = lastOf(request);
    const text = textOf(last);
    if (last.role === "tool") return [who === "pc" ? "Check done." : "Delegation done."];
    if (text.includes("Who answers")) return [`Answered by the ${who === "pc" ? "PC's" : "orchestrator's"} model.`];
    if (who === "orchestrator" && text.includes("Delegate the parts")) {
      return { toolCalls: [{ name: "remote_task", arguments: { pc: "Build box", prompt: "Write the parts.", description: "Parts" } }] };
    }
    if (who === "pc" && text.includes("Run the check")) return { toolCalls: [{ name: "bash", arguments: { command: CHECK_COMMAND } }] };
    if (text.includes("Write the parts")) return PIECES;
    return [`Hello from the ${who}.`];
  };
}
