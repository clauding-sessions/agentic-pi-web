// [agentic-fork] The templates gallery (plan §2.1, P6): workflows that ship with Pi Web, local and
// versioned with the code. "Use template" creates an inactive copy with `meta.templateId`; folders,
// credentials and models stay empty for the user to fill in.

import type { Connections, WorkflowNode } from "./types";

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  category: "agents" | "triggers" | "forms" | "quality";
  nodes: WorkflowNode[];
  connections: Connections;
  /** Rows seeded into the evaluation dataset of the copy. */
  dataset?: { input: Record<string, unknown>; expected?: unknown }[];
}

const node = (id: string, name: string, type: string, position: [number, number], parameters: Record<string, unknown> = {}): WorkflowNode => ({ id, name, type, typeVersion: 1, position, parameters: parameters as WorkflowNode["parameters"] });
const main = (from: string, to: string, output = 0): Connections => ({ [from]: { main: [...Array.from({ length: output }, () => []), [{ node: to, type: "main", index: 0 }]] } });
const merge = (...parts: Connections[]): Connections => {
  const result: Connections = {};
  for (const part of parts) {
    for (const [source, ports] of Object.entries(part)) {
      const target = (result[source] ??= {}) as Record<string, (Connections[string]["main"] & object)>;
      for (const [port, outputs] of Object.entries(ports)) {
        const list = (target[port] ??= []);
        (outputs ?? []).forEach((connections, index) => {
          list[index] = [...(list[index] ?? []), ...(connections ?? [])];
        });
      }
    }
  }
  return result;
};

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  {
    id: "weekly-branch-review",
    name: "Weekly branch review",
    description: "Every Monday at 8:00 an agent reviews the open branches of a project and sends you a push summary.",
    category: "agents",
    nodes: [
      node("t", "Every Monday", "pi.scheduleTrigger", [0, 0], { rules: { rule: [{ interval: "weeks", weeksInterval: 1, triggerAtDay: [1], triggerAtHour: 8, triggerAtMinute: 0 }] } }),
      node("a", "Reviewer", "pi.agent", [260, 0], { cwd: "", tools: "read-only", prompt: "List the git branches that are not merged into the default branch. For each one, summarise in two sentences what it changes and whether it looks ready to merge. End with the three most important follow-ups." }),
      node("n", "Send summary", "pi.notify", [560, 0], { title: "Weekly branch review", body: "={{ $json.text.slice(0, 400) }}" }),
    ],
    connections: merge(main("Every Monday", "Reviewer"), main("Reviewer", "Send summary")),
  },
  {
    id: "webhook-bug-triage",
    name: "Bug triage by webhook",
    description: "A bug report arrives by webhook; an agent rates it, and a critical one sends you a push notification.",
    category: "triggers",
    nodes: [
      node("w", "Bug report", "pi.webhook", [0, 0], { httpMethod: ["POST"], path: "bug-report", responseMode: "onReceived", authentication: "headerAuth", options: { rawBody: false } }),
      node("a", "Triage", "pi.agent", [260, 0], { cwd: "", tools: "read-only", prompt: "=Rate this bug report for the project in the working folder. Report:\n{{ JSON.stringify($json.body) }}" }),
      node("p", "Rating", "pi.outputParser", [260, 260], { schemaType: "fromExample", example: "{\n  \"severity\": \"critical\",\n  \"summary\": \"\",\n  \"suspectedFiles\": []\n}" }),
      node("i", "Critical?", "core.if", [560, 0], { conditions: { combinator: "and", options: { caseSensitive: false, typeValidation: "loose" }, conditions: [{ leftValue: "={{ $json.structured.severity }}", rightValue: "critical", operator: { type: "string", operation: "equals" } }] } }),
      node("n", "Alert", "pi.notify", [820, -80], { title: "Critical bug", body: "={{ $json.structured.summary }}", urgency: "high" }),
    ],
    connections: merge(main("Bug report", "Triage"), main("Triage", "Critical?"), main("Critical?", "Alert"), { Rating: { ai_outputParser: [[{ node: "Triage", type: "ai_outputParser", index: 0 }]] } } as Connections),
  },
  {
    id: "chat-assistant",
    name: "Chat assistant with memory",
    description: "A hosted chat page; an agent answers each message and remembers the conversation per visitor.",
    category: "agents",
    nodes: [
      node("c", "Chat", "pi.chatTrigger", [0, 0], { title: "Project assistant", initialMessage: "Hi! Ask me about the project." }),
      node("a", "Assistant", "pi.agent", [260, 0], { cwd: "", tools: "read-only", prompt: "={{ $json.chatInput }}", sessionMode: "persistent", memoryKey: "={{ $json.sessionId }}" }),
    ],
    connections: main("Chat", "Assistant"),
  },
  {
    id: "form-to-agent",
    name: "Request form for an agent",
    description: "A hosted form collects a request; an agent works on it and the form shows the answer.",
    category: "forms",
    nodes: [
      node("f", "Request form", "pi.formTrigger", [0, 0], { path: "request", formTitle: "Ask the agent", responseMode: "lastNode", formFields: { values: [
        { fieldLabel: "Topic", fieldType: "text", requiredField: true },
        { fieldLabel: "Details", fieldType: "textarea" },
      ] } }),
      node("a", "Agent", "pi.agent", [260, 0], { cwd: "", tools: "read-only", prompt: "=Topic: {{ $json.Topic }}\n\n{{ $json.Details }}" }),
      node("d", "Answer", "core.form", [520, 0], { operation: "completion", completionTitle: "Answer", completionMessage: "={{ $json.text }}" }),
    ],
    connections: merge(main("Request form", "Agent"), main("Agent", "Answer")),
  },
  {
    id: "approval-before-action",
    name: "Approval before an agent acts",
    description: "An agent drafts release notes, you get a push to approve or reject them, and only an approval goes on.",
    category: "forms",
    nodes: [
      node("m", "Start", "pi.manualTrigger", [0, 0]),
      node("a", "Draft", "pi.agent", [240, 0], { cwd: "", tools: "read-only", prompt: "Draft the release notes for the changes since the last tag. Do not change any file." }),
      node("p", "Approval", "core.approval", [500, 0], { title: "Approve the release notes?", message: "={{ $json.text }}", limitWaitTime: true, resumeAmount: 2, resumeUnit: "days" }),
      node("y", "Approved", "pi.notify", [780, -80], { title: "Release notes approved", body: "The workflow goes on." }),
      node("r", "Rejected", "core.noOp", [780, 80]),
    ],
    connections: merge(main("Start", "Draft"), main("Draft", "Approval"), main("Approval", "Approved"), main("Approval", "Rejected", 1)),
  },
  {
    id: "daily-git-digest",
    name: "Daily git digest",
    description: "Every evening the day's commits of a repository are summarised by an agent and pushed to you.",
    category: "triggers",
    nodes: [
      node("t", "Every evening", "pi.scheduleTrigger", [0, 0], { rules: { rule: [{ interval: "days", triggerAtHour: 18, triggerAtMinute: 0 }] } }),
      node("g", "Today's commits", "core.executeCommand", [240, 0], { cwd: "", command: "git log --since=midnight --pretty='%h %an: %s'" }),
      node("a", "Summarise", "pi.agent", [500, 0], { cwd: "", tools: "none", prompt: "=Summarise today's commits in five bullet points for a status update:\n{{ $json.stdout }}" }),
      node("n", "Send digest", "pi.notify", [760, 0], { title: "Today's commits", body: "={{ $json.text.slice(0, 400) }}" }),
    ],
    connections: merge(main("Every evening", "Today's commits"), main("Today's commits", "Summarise"), main("Summarise", "Send digest")),
  },
  {
    id: "agent-evaluation",
    name: "Evaluate an agent",
    description: "A test dataset runs through an agent; each answer is scored against the expected one, and the Evaluations tab compares runs.",
    category: "quality",
    nodes: [
      node("t", "Evaluation Trigger", "pi.evaluationTrigger", [0, 0]),
      node("a", "Agent", "pi.agent", [260, 0], { cwd: "", tools: "none", prompt: "=Answer in one word: {{ $json.question }}" }),
      node("e", "Score", "core.evaluation", [520, 0], { operation: "setMetrics", metrics: { values: [
        { name: "correct", type: "contains", actual: "={{ $json.text }}", expected: "={{ $('Evaluation Trigger').item.json.expected }}" },
        { name: "similarity", type: "similarity", actual: "={{ $json.text }}", expected: "={{ $('Evaluation Trigger').item.json.expected }}" },
      ] } }),
    ],
    connections: merge(main("Evaluation Trigger", "Agent"), main("Agent", "Score")),
    dataset: [
      { input: { question: "What is the capital of France?" }, expected: "Paris" },
      { input: { question: "Which planet is known as the red planet?" }, expected: "Mars" },
      { input: { question: "What is 12 times 12?" }, expected: "144" },
    ],
  },
];

export function templateById(id: string): WorkflowTemplate | undefined {
  return WORKFLOW_TEMPLATES.find((template) => template.id === id);
}
