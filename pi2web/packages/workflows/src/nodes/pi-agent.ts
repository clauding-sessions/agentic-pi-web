// Pi Agent · pi.agent (06-pi-agent.md): a profile (or Pi's defaults) and its sub-nodes resolved into a plan; every run is a pi
// session of the server's driver (agent/run.ts). Behind public data the plan is read-only unless the node says otherwise (W2).

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WorkflowError } from "../errors.ts";
import type { NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";
import type { AgentPlan, PlanSources } from "../agent/plan.ts";
import { isPublicInputRestricted, publicInputPlan } from "../agent/public-input.ts";
import { runAgent } from "../agent/run.ts";
import type { AgentRunOptions } from "../agent/run-types.ts";
import { getAgentSessionDriver } from "../agent/session.ts";
import { isExpression } from "../expressions/parse.ts";
import { PI_AGENT_PROPERTIES } from "./pi-agent-properties.ts";
import {
  attachmentDir,
  EXTERNAL_DATA_NOTICE,
  FALLBACK_SOURCES,
  INLINE_IMAGE_TYPES,
  markExternalDataTemplate,
  MAX_INLINE_IMAGE_BYTES,
  planFor,
  safeFileName,
} from "./agent-run-input.ts";

export const piAgent: NodeType = {
  apiVersion: 1,
  name: "agent",
  displayName: "Pi Agent",
  description: "Runs a Pi agent with its own prompt, model and tools; every run is a Pi session",
  icon: "builtin:bot",
  group: ["agent"],
  aliases: ["ai", "agent", "llm", "pi", "prompt"],
  versions: [1],
  defaultVersion: 1,
  inputs: [
    { type: "main" },
    { type: "ai_model", displayName: "Model", maxConnections: 1 },
    { type: "ai_subagent", displayName: "Subagents" },
    { type: "ai_skills", displayName: "Skills", maxConnections: 1 },
    { type: "ai_mcp", displayName: "MCP", maxConnections: 1 },
    { type: "ai_tools", displayName: "Tools", maxConnections: 1 },
    { type: "ai_tool", displayName: "Workflow tools" },
    { type: "ai_memory", displayName: "Memory", maxConnections: 1 },
    { type: "ai_outputParser", displayName: "Output", maxConnections: 1 },
  ],
  outputs: [{ type: "main" }],
  properties: PI_AGENT_PROPERTIES,
  // A builder test run (10 §2) starts no session and costs nothing: the item says what would run,
  // and an output parser's example stands in for the answer so later nodes can be tried.
  async dryRun(ctx) {
    const inputItems = ctx.getInputData();
    const once = ctx.getNodeParameter<string>("executionMode", 0, "eachItem") === "once";
    const indexes = once ? [0] : inputItems.map((_, index) => index);
    const parser = ctx.getSubNodes("ai_outputParser")[0];
    return [indexes.map((itemIndex) => {
      const profile = String(ctx.getNodeParameter<string>("agentProfile", itemIndex, "") ?? "").trim();
      let prompt: string;
      try {
        prompt = ctx.getNodeParameter<string>("promptSource", itemIndex, "define") === "fromInput"
          ? String(inputItems[itemIndex]?.json.chatInput ?? inputItems[itemIndex]?.json.prompt ?? "")
          : String(ctx.getNodeParameter<string>("prompt", itemIndex, "") ?? "");
      } catch (error) {
        prompt = `(prompt fails: ${error instanceof Error ? error.message : String(error)})`;
      }
      let structured: unknown;
      if (parser && parser.getParameter<string>("schemaType", itemIndex, "fromExample") === "fromExample") {
        try {
          structured = JSON.parse(String(parser.getParameter<string>("example", itemIndex, "")));
        } catch {
          structured = undefined;
        }
      }
      const who = profile ? `Agent '${profile}'` : `Agent "${ctx.node.name}"`;
      return {
        json: {
          text: `<dry run: ${who} would run in ${String(ctx.getNodeParameter<string>("cwd", itemIndex, "") || "(no folder)")} with prompt: ${prompt.slice(0, 500)}>`,
          dryRun: true,
          ...(structured !== undefined ? { structured } : {}),
          turns: 0,
          costUsd: 0,
        },
        pairedItem: { item: itemIndex },
      };
    })];
  },
  async execute(ctx) {
    const inputItems = ctx.getInputData();
    const once = ctx.getNodeParameter<string>("executionMode", 0, "eachItem") === "once";
    const indexes = once ? [0] : inputItems.map((_, index) => index);
    if (indexes.length === 0) return [[]];
    const parallel = once ? 1 : Math.min(Math.max(Math.floor(Number(ctx.getNodeParameter<number>("parallelItems", 0, 1)) || 1), 1), 8);
    const results: (Item | undefined)[] = new Array(indexes.length);
    const stopOnError = (ctx.node.onError ?? "stopWorkflow") === "stopWorkflow";
    const driver = getAgentSessionDriver();
    const sourcesByCwd = new Map<string, Promise<PlanSources>>();
    const sourcesFor = (cwd: string) => {
      let sources = sourcesByCwd.get(cwd);
      if (!sources) {
        sources = driver.loadPlanSources ? driver.loadPlanSources(cwd) : Promise.resolve(FALLBACK_SOURCES);
        sourcesByCwd.set(cwd, sources);
      }
      return sources;
    };
    let profileReported = false;
    // Attachment folders written for an item, removed once its run ended.
    const attachmentDirs = new Map<number, string>();

    const prepare = async (itemIndex: number): Promise<AgentRunOptions> => {
      const cwd = String(ctx.getNodeParameter<string>("cwd", itemIndex, "") ?? "").trim();
      if (!cwd) throw new WorkflowError("cwd_not_allowed", "Project folder is required", { itemIndex });
      await ctx.assertCwdAllowed(cwd);
      let plan: AgentPlan;
      try {
        plan = publicInputPlan(ctx, planFor(ctx, itemIndex, await sourcesFor(cwd)));
      } catch (error) {
        if (error instanceof WorkflowError) error.itemIndex ??= itemIndex;
        throw error;
      }
      // The profile as it ran is frozen with the execution (06 §2).
      if (plan.frozenProfile && !profileReported) {
        profileReported = true;
        ctx.sendProgress({ kind: "resolved_profile", profile: plan.frozenProfile as unknown as Record<string, unknown> });
      }
      const source = ctx.getNodeParameter<string>("promptSource", itemIndex, "define");
      let prompt: string;
      const mark = ctx.getNodeParameter<boolean>("markExternalData", itemIndex, true) !== false;
      if (source === "fromInput") {
        const json = inputItems[itemIndex]?.json ?? {};
        const value = json.chatInput ?? json.prompt;
        if (typeof value !== "string" || !value.trim()) {
          throw new WorkflowError("invalid_parameter", "The input item has no chatInput or prompt field", { itemIndex });
        }
        prompt = mark ? `<external-data>\n${value}\n</external-data>` : value;
      } else {
        const raw = ctx.node.parameters.prompt;
        prompt = String(
          mark && typeof raw === "string" && isExpression(raw)
            ? ctx.evaluateExpression(markExternalDataTemplate(raw), itemIndex) ?? ""
            : ctx.getNodeParameter<string>("prompt", itemIndex, "") ?? "",
        );
      }
      if (!prompt.trim()) throw new WorkflowError("invalid_parameter", "The prompt is empty", { itemIndex });
      if (mark && prompt.includes("<external-data>")) prompt = `${prompt}\n\n${EXTERNAL_DATA_NOTICE}`;

      const sessionMode = plan.memory?.type === "session" ? "persistent" : ctx.getNodeParameter<AgentRunOptions["sessionMode"]>("sessionMode", itemIndex, "new");
      const memoryKey = String(ctx.getNodeParameter<string>("memoryKey", itemIndex, "default") ?? "default").trim() || "default";
      // Window memory: the last answers of this node with this key as context (06 §5.3 pi.memory).
      if (plan.memory?.type === "window" && driver.recentOutputs) {
        const earlier = await driver.recentOutputs(ctx.workflow.id, ctx.node.name, memoryKey, plan.memory.windowSize);
        if (earlier.length) {
          prompt = `Your answers in earlier runs (oldest first), for context:\n${earlier.map((text, index) => `<earlier-answer n="${index + 1}">\n${text}\n</earlier-answer>`).join("\n")}\n\n${prompt}`;
        }
      }

      // Attachments from the item's binary data (06 §3): images go with the prompt, other files
      // are written into the project folder and named in the prompt.
      const attachmentFields = String(ctx.getNodeParameter<string>("attachments", itemIndex, "") ?? "").split(",").map((field) => field.trim()).filter(Boolean);
      const images: AgentRunOptions["images"] = [];
      const files: string[] = [];
      const taken = new Set<string>();
      for (const field of attachmentFields) {
        const binary = inputItems[itemIndex]?.binary?.[field];
        if (!binary) {
          ctx.addHint(`The item has no binary field "${field}" to attach`, "warning");
          continue;
        }
        const data = await ctx.helpers.getBinaryDataBuffer(itemIndex, field);
        if (INLINE_IMAGE_TYPES.has(binary.mimeType) && data.length <= MAX_INLINE_IMAGE_BYTES) {
          images.push({ type: "image", data: data.toString("base64"), mimeType: binary.mimeType });
          continue;
        }
        const dir = attachmentDir(cwd, ctx.execution.id, itemIndex);
        if (!files.length) {
          await mkdir(dir, { recursive: true });
          // Keep the inputs out of the project's git status.
          await writeFile(join(dir, "..", ".gitignore"), "*\n").catch(() => {});
          attachmentDirs.set(itemIndex, dir);
        }
        const path = join(dir, safeFileName(binary.fileName, field, taken));
        await writeFile(path, data);
        files.push(`- ${path} (${binary.mimeType}, ${data.length} bytes)`);
      }
      if (files.length) prompt = `${prompt}\n\nAttached files (read them from disk):\n${files.join("\n")}`;

      const number = (name: string, fallback?: number) => {
        const value = Number(ctx.getNodeParameter<number>(name, itemIndex, fallback as number));
        return Number.isFinite(value) && value > 0 ? value : fallback;
      };
      const maxCostUsd = number("limits.maxCostUsd");
      const maxTokens = number("limits.maxTokens");
      const keepAlive = Number(ctx.getNodeParameter<number>("limits.keepSessionAliveMs", itemIndex, 120_000));
      const includeTranscript = ctx.getNodeParameter<string>("output.includeTranscript", itemIndex, "none");
      const cleanup = ctx.getNodeParameter<string>("worktreeCleanup", itemIndex, "onSuccess");
      const templateSessionId = String(ctx.getNodeParameter<string>("templateSessionId", itemIndex, "") ?? "").trim();
      return {
        ctx,
        itemIndex,
        plan,
        prompt,
        images,
        limits: {
          maxTurns: plan.maxTurns,
          timeoutMs: number("limits.timeoutMs", 1_800_000) ?? 1_800_000,
          ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
          ...(maxTokens !== undefined ? { maxTokens } : {}),
        },
        keepSessionAliveMs: Number.isFinite(keepAlive) && keepAlive >= 0 ? keepAlive : 120_000,
        dialogPolicy: ctx.getNodeParameter<string>("dialogPolicy", itemIndex, "cancel") === "fail" ? "fail" : "cancel",
        waitForSubagents: ctx.getNodeParameter<boolean>("waitForSubagents", itemIndex, true) !== false,
        includeWrittenFiles: ctx.getNodeParameter<boolean>("output.includeWrittenFiles", itemIndex, true) !== false,
        includeTranscript: includeTranscript === "final" || includeTranscript === "messages" ? includeTranscript : "none",
        sessionMode: sessionMode === "persistent" || sessionMode === "forkTemplate" ? sessionMode : "new",
        memoryKey,
        ...(templateSessionId ? { templateSessionId } : {}),
        keepSessionOnConfigChange: ctx.getNodeParameter<boolean>("keepSessionOnConfigChange", itemIndex, false) === true && !isPublicInputRestricted(ctx),
        worktreeCleanup: cleanup === "always" || cleanup === "never" ? cleanup : "onSuccess",
      };
    };

    const removeAttachments = async (itemIndex: number) => {
      const dir = attachmentDirs.get(itemIndex);
      attachmentDirs.delete(itemIndex);
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    };
    let next = 0;
    let failure: unknown;
    const worker = async () => {
      while (next < indexes.length && failure === undefined && !ctx.signal.aborted) {
        const slot = next++;
        const itemIndex = indexes[slot];
        if (itemIndex === undefined) break;
        try {
          results[slot] = await runAgent(await prepare(itemIndex));
        } catch (error) {
          await removeAttachments(itemIndex);
          if (stopOnError || (error instanceof WorkflowError && (error.code === "budget_exceeded" || error.code === "canceled"))) {
            failure ??= error;
            return;
          }
          ctx.reportItemError(itemIndex, {
            name: error instanceof Error ? error.name : "Error",
            message: error instanceof Error ? error.message : String(error),
            ...(error instanceof WorkflowError ? { code: error.code } : {}),
          });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(parallel, indexes.length) }, worker));
    await Promise.all([...attachmentDirs.keys()].map(removeAttachments));
    if (failure !== undefined) throw failure;
    return [results.filter((item): item is Item => item !== undefined)];
  },
};
