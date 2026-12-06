/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// For the workflow agent tests against the real system pi: workflows built
// from nodes and edges, run through the routes to their end, and the model
// requests the mock provider saw, read by their parts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export type Call = (path: string, body?: unknown, method?: string) => Response | Promise<Response>;

export const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

export const node = (name: string, type: string, parameters: Record<string, unknown> = {}, position: [number, number] = [0, 0]) =>
  ({ id: name.replace(/\W/g, "_"), name, type, typeVersion: 1, position, parameters });

/** `[from, to, type?]`: a main edge, or a sub-node's (`ai_*`) into its agent. */
export function connect(edges: [string, string, string?][]) {
  const connections: Record<string, Record<string, { node: string; type: string; index: number }[][]>> = {};
  for (const [from, to, type = "main"] of edges) {
    const outputs = ((connections[from] ??= {})[type] ??= [[]]);
    outputs[0]?.push({ node: to, type, index: 0 });
  }
  return connections;
}

export async function until<T>(read: () => T | Promise<T>, what: string, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Creates the workflow (or saves it over `id`), runs it by hand and waits for its end; the execution with its data. */
export async function runWorkflow(call: Call, workflow: Record<string, unknown>, id?: string): Promise<any> {
  let workflowId = id;
  if (workflowId) {
    const current = await json(call(`/api/workflows/${workflowId}`));
    const saved = await json(call(`/api/workflows/${workflowId}`, { workflow: { ...current.workflow, ...workflow }, versionId: current.workflow.versionId }, "PUT"));
    assert.ok(saved.workflow, JSON.stringify(saved));
  } else {
    const created = await json(call("/api/workflows", { workflow }));
    assert.ok(created.workflow?.id, JSON.stringify(created));
    workflowId = created.workflow.id;
  }
  const run = await json(call(`/api/workflows/${workflowId}/run`, {}));
  assert.ok(run.executionId, JSON.stringify(run));
  const done = await until(async () => {
    const answer = await json(call(`/api/workflows/executions/${run.executionId}?includeData=1`));
    return ["success", "error", "canceled", "crashed"].includes(answer.execution?.status) ? answer : undefined;
  }, "the execution", 90_000);
  return { ...done, workflowId };
}

/** The first output item of a node's first run. */
export const outputOf = (done: any, nodeName: string): any => done.runData?.[nodeName]?.[0]?.data?.main?.[0]?.[0]?.json;

export const entriesOf = (file: string): any[] => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));

const textOf = (content: any): string => (typeof content === "string" ? content : (content ?? []).map((p: any) => p.text ?? "").join(""));
export const systemOf = (request: any): string => textOf(request.messages?.find((m: any) => m.role === "system" || m.role === "developer")?.content) + textOf(request.system);
export const firstUser = (request: any): string => textOf(request.messages?.find((m: any) => m.role === "user")?.content);
export const userTexts = (request: any): string[] => (request.messages ?? []).filter((m: any) => m.role === "user").map((m: any) => textOf(m.content));
export const toolResults = (request: any): number => (request.messages ?? []).filter((m: any) => m.role === "tool").length;
export const toolNames = (request: any): string[] => (request.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name).sort();
