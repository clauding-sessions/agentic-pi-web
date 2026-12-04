// The bridge's workflow tools on the server's side (T9.3): which tools a
// session gets, and its calls. What a session may call comes from its own file
// (proc.workflow, read by the process manager at start), never from the call:
// a workflow agent runs only the sub-workflows its node chose, a builder works
// only on its own workflow. A real test run needs the person's consent: the
// first call answers with a question and a one-time token, the bridge asks
// (pi's confirm dialog) and sends the answer with the token.
import { randomBytes } from "node:crypto";
import { BridgeError } from "@pi2web/bridge/channel";
import type { WorkflowToolAnswer, WorkflowToolsConfig } from "@pi2web/bridge";
import type { SessionProcess } from "@pi2web/server";
import { BUILDER_TOOL_NAMES, type BuilderToolName } from "@pi2web/shared/workflow-session";
import { WorkflowError, type WorkflowService } from "@pi2web/workflows";
import { runWorkflowTool, workflowToolResultText } from "@pi2web/workflows/agent/workflow-tools";
import { truncateResult, type WorkflowBuilder } from "@pi2web/workflows/builder/host";
import { z } from "zod";
import { builderCall, builderToolDefs, TestRun, type BuilderLists } from "./builder-tools.ts";

const CallSchema = z.object({ tool: z.string().min(1).max(64), toolCallId: z.string().min(1).max(200), params: z.unknown() });
const ConfirmSchema = z.object({ token: z.string().regex(/^[0-9a-f]{32}$/), confirmed: z.boolean() });
const CancelSchema = z.object({ toolCallId: z.string().min(1).max(200) });
const Params = z.record(z.string(), z.unknown());
/** Calls one session may have open at once; more are refused. */
const MAX_OPEN_CALLS = 16;
const MAX_QUESTIONS = 4;
const QUESTION_TTL_MS = 24 * 60 * 60 * 1000;
/** A sub-workflow tool's answer arrives a little after its own timeout. */
const ANSWER_MARGIN_MS = 30_000;

interface Question {
  toolCallId: string;
  params: z.infer<typeof TestRun>;
  expires: number;
}

export interface ToolCallDeps {
  service(): WorkflowService;
  builder(service: WorkflowService): WorkflowBuilder;
  lists: BuilderLists;
}

const errorText = (error: unknown): string => {
  // Engine errors are written for the user (and the model); anything else stays in the log.
  if (error instanceof WorkflowError) return error.message;
  if (error instanceof Error && "code" in error && typeof (error as { status?: unknown }).status === "number") return error.message;
  return "The tool failed.";
};

export class WorkflowToolCalls {
  private readonly deps: ToolCallDeps;
  private readonly calls = new WeakMap<SessionProcess, Map<string, AbortController>>();
  private readonly questions = new WeakMap<SessionProcess, Map<string, Question>>();

  constructor(deps: ToolCallDeps) {
    this.deps = deps;
  }

  config(proc: SessionProcess): WorkflowToolsConfig {
    const info = proc.workflow;
    if (info?.kind === "builder") return { tools: builderToolDefs() };
    if (info?.kind !== "workflow") return { tools: [] };
    return {
      tools: info.tools.map((tool) => ({
        name: tool.name,
        label: tool.name,
        description: tool.description || `Runs the workflow ${tool.workflowId}`,
        parameters: tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object", properties: {}, additionalProperties: true },
        timeoutMs: tool.timeoutMs + ANSWER_MARGIN_MS,
      })),
    };
  }

  async call(proc: SessionProcess, raw: unknown): Promise<WorkflowToolAnswer> {
    const parsed = CallSchema.safeParse(raw);
    if (!parsed.success) throw new BridgeError("bad_request", "Invalid tool call.");
    const { tool, toolCallId, params } = parsed.data;
    const info = proc.workflow;
    if (info?.kind === "builder" && (BUILDER_TOOL_NAMES as readonly string[]).includes(tool)) {
      const name = tool as BuilderToolName;
      if (name === "workflow_test_run") return this.testRun(proc, toolCallId, params);
      return this.tracked(proc, toolCallId, async () => {
        const service = this.deps.service();
        return builderCall(this.deps.builder(service), info.workflowId, name, params, this.deps.lists);
      });
    }
    const spec = info?.kind === "workflow" ? info.tools.find((entry) => entry.name === tool) : undefined;
    if (!spec) throw new BridgeError("bad_request", "This session has no such tool.");
    const input = Params.safeParse(params ?? {});
    if (!input.success) return { text: "The tool's arguments must be an object.", isError: true };
    return this.tracked(proc, toolCallId, async (signal) => {
      const result = await runWorkflowTool(this.deps.service(), spec, input.data, signal);
      return { text: workflowToolResultText(result), details: { executionId: result.executionId, status: result.status }, ...(result.status === "success" ? {} : { isError: true }) };
    });
  }

  async confirm(proc: SessionProcess, raw: unknown): Promise<WorkflowToolAnswer> {
    const parsed = ConfirmSchema.safeParse(raw);
    if (!parsed.success) throw new BridgeError("bad_request", "Invalid answer.");
    const open = this.questions.get(proc);
    const question = open?.get(parsed.data.token);
    open?.delete(parsed.data.token);
    const info = proc.workflow;
    if (!question || question.expires < Date.now() || info?.kind !== "builder") throw new BridgeError("bad_request", "The question is no longer open.");
    if (!parsed.data.confirmed) return { text: "The person declined the real test run. A dry run costs nothing." };
    return this.runTest(proc, info.workflowId, question.toolCallId, question.params, true);
  }

  cancel(proc: SessionProcess, raw: unknown): Record<string, never> {
    const parsed = CancelSchema.safeParse(raw);
    if (parsed.success) this.calls.get(proc)?.get(parsed.data.toolCallId)?.abort();
    return {};
  }

  private testRun(proc: SessionProcess, toolCallId: string, params: unknown): Promise<WorkflowToolAnswer> | WorkflowToolAnswer {
    const info = proc.workflow;
    if (info?.kind !== "builder") throw new BridgeError("bad_request", "This session has no such tool.");
    const input = TestRun.safeParse(params ?? {});
    if (!input.success) return { text: "The tool's arguments are not valid.", isError: true };
    if (!input.data.realAgents) return this.runTest(proc, info.workflowId, toolCallId, input.data, false);
    let agents: number;
    try {
      const proposal = this.deps.builder(this.deps.service()).getProposal(info.workflowId);
      if (!proposal || proposal.id !== input.data.proposalId) return { text: "The proposal is no longer open; propose again", isError: true };
      agents = proposal.workflow.nodes.filter((node) => node.type === "pi.agent" && !node.disabled).length;
    } catch (error) {
      return { text: errorText(error), isError: true };
    }
    const open = this.questions.get(proc) ?? new Map<string, Question>();
    this.questions.set(proc, open);
    for (const [token, question] of open) if (question.expires < Date.now()) open.delete(token);
    if (open.size >= MAX_QUESTIONS) return { text: "Too many questions are open; wait for the person's answers.", isError: true };
    const token = randomBytes(16).toString("hex");
    open.set(token, { toolCallId, params: input.data, expires: Date.now() + QUESTION_TTL_MS });
    return {
      confirm: {
        title: "Run the test for real?",
        message: `${agents} agent node${agents === 1 ? "" : "s"} will start real sessions and cost model usage; commands, file and git changes, code and notifications run too.`,
      },
      token,
    };
  }

  private runTest(proc: SessionProcess, workflowId: string, toolCallId: string, input: z.infer<typeof TestRun>, realRun: boolean): Promise<WorkflowToolAnswer> {
    return this.tracked(proc, toolCallId, async (signal) => {
      const builder = this.deps.builder(this.deps.service());
      const result = await builder.testRun(workflowId, { proposalId: input.proposalId, ...(input.startItems ? { startItems: input.startItems } : {}), realRun }, signal);
      return { text: truncateResult(result) };
    });
  }

  /** Runs a call that Stop can end; an engine error becomes the tool's error text. */
  private async tracked(proc: SessionProcess, toolCallId: string, work: (signal: AbortSignal) => Promise<{ text: string; details?: Record<string, unknown>; isError?: boolean }>): Promise<WorkflowToolAnswer> {
    const open = this.calls.get(proc) ?? new Map<string, AbortController>();
    this.calls.set(proc, open);
    if (open.size >= MAX_OPEN_CALLS) return { text: "Too many tool calls are running at once.", isError: true };
    const controller = new AbortController();
    open.set(toolCallId, controller);
    try {
      return await work(controller.signal);
    } catch (error) {
      return { text: `Error: ${errorText(error)}`, isError: true };
    } finally {
      if (open.get(toolCallId) === controller) open.delete(toolCallId);
    }
  }
}
