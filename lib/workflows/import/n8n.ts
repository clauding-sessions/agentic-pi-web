// [agentic-fork] Import of n8n workflows (D5, plan §2.1: n8n structure, own type names): a mapping
// table from n8n node types to core.* / pi.*, with the parameter changes where the two differ.
// Connections, positions, pin data and most parameters keep n8n's shape. Unknown types stay as
// they are (an `unknown_node_type` issue keeps the workflow from being activated); credentials are
// dropped with a warning (the person creates them in Pi Web).

import { newId } from "../ids";

type Json = Record<string, unknown>;

export interface ImportResult {
  workflow: Json;
  warnings: string[];
  /** True when the input already was a Pi Web workflow. */
  native: boolean;
}

const BASE = "n8n-nodes-base.";
const LANGCHAIN = "@n8n/n8n-nodes-langchain.";

/** n8n type → Pi Web type (same parameters unless `convert` says otherwise). */
const TYPE_MAP: Record<string, string> = {
  manualTrigger: "pi.manualTrigger",
  scheduleTrigger: "pi.scheduleTrigger",
  webhook: "pi.webhook",
  executeWorkflowTrigger: "pi.executeWorkflowTrigger",
  errorTrigger: "pi.errorTrigger",
  if: "core.if",
  switch: "core.switch",
  filter: "core.filter",
  merge: "core.merge",
  set: "core.set",
  code: "core.code",
  noOp: "core.noOp",
  splitInBatches: "core.loopOverItems",
  wait: "core.wait",
  sort: "core.sort",
  limit: "core.limit",
  aggregate: "core.aggregate",
  splitOut: "core.splitOut",
  removeDuplicates: "core.removeDuplicates",
  summarize: "core.summarize",
  renameKeys: "core.renameKeys",
  dateTime: "core.dateTime",
  crypto: "core.crypto",
  html: "core.html",
  markdown: "core.markdown",
  xml: "core.xml",
  convertToFile: "core.convertToFile",
  extractFromFile: "core.extractFromFile",
  compression: "core.compression",
  executeCommand: "core.executeCommand",
  readWriteFile: "core.readWriteFiles",
  respondToWebhook: "core.respondToWebhook",
  executeWorkflow: "core.executeWorkflow",
  stopAndError: "core.stopAndError",
  stickyNote: "core.stickyNote",
};

const LANGCHAIN_MAP: Record<string, string> = {
  agent: "pi.agent",
  outputParserStructured: "pi.outputParser",
  memoryBufferWindow: "pi.memory",
  toolWorkflow: "pi.workflowTool",
};

const SUBNODE_CONNECTIONS: Record<string, string> = {
  ai_languageModel: "ai_model",
  ai_outputParser: "ai_outputParser",
  ai_memory: "ai_memory",
  ai_tool: "ai_tool",
};

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SCHEDULE_FIELD: Record<string, string> = { cronExpression: "cron", seconds: "seconds", minutes: "minutes", hours: "hours", days: "days", weeks: "weeks", months: "months" };

/** n8n parameters → Pi Web parameters for the types whose shape differs. */
function convertParameters(type: string, parameters: Json, warnings: string[], name: string): Json {
  switch (type) {
    case "pi.scheduleTrigger": {
      const intervals = (isRecord(parameters.rule) && Array.isArray(parameters.rule.interval)) ? parameters.rule.interval as Json[] : [];
      const rule = intervals.map((entry) => {
        const interval = SCHEDULE_FIELD[String(entry.field ?? "days")] ?? "days";
        return { ...entry, interval, ...(interval === "cron" ? { expression: entry.expression } : {}), field: undefined };
      }).map((entry) => Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined)));
      return { rules: { rule: rule.length ? rule : [{ interval: "days", triggerAtHour: 0, triggerAtMinute: 0 }] } };
    }
    case "core.code": {
      const language = parameters.language === "pythonNative" || parameters.language === "python" ? "python" : "javaScript";
      const mode = parameters.mode === "runOnceForEachItem" ? "runOnceForEachItem" : "runOnceForAllItems";
      return {
        language,
        mode,
        ...(language === "python" ? { pythonCode: parameters.pythonCode ?? "" } : mode === "runOnceForEachItem" ? { jsCodeEach: parameters.jsCode ?? "" } : { jsCode: parameters.jsCode ?? "" }),
      };
    }
    case "core.readWriteFiles":
      if (parameters.operation === "write") return { operation: "write", fileName: parameters.fileName ?? "", dataPropertyName: parameters.dataPropertyName ?? "data", ...(isRecord(parameters.options) ? { options: parameters.options } : {}) };
      return { operation: "read", fileSelector: parameters.fileSelector ?? "", dataPropertyName: "data" };
    case "core.executeCommand":
      warnings.push(`"${name}": Execute Command needs a project folder (cwd) in Pi Web`);
      return { command: parameters.command ?? "", executeOnce: parameters.executeOnce !== false, cwd: "" };
    case "pi.agent": {
      warnings.push(`"${name}": the n8n AI Agent became a Pi Agent; choose its project folder and, if you like, an agent profile`);
      const options = isRecord(parameters.options) ? parameters.options : {};
      return {
        promptSource: parameters.promptType === "define" ? "define" : "fromInput",
        prompt: parameters.text ?? "",
        cwd: "",
        ...(typeof options.systemMessage === "string" && options.systemMessage ? { systemPromptMode: "append", systemPrompt: options.systemMessage } : {}),
        ...(typeof options.maxIterations === "number" ? { limits: { maxTurns: options.maxIterations } } : {}),
      };
    }
    case "pi.outputParser":
      return parameters.schemaType === "manual" || parameters.inputSchema
        ? { schemaType: "manual", schema: parameters.inputSchema ?? "{}" }
        : { schemaType: "fromExample", example: parameters.jsonSchemaExample ?? "{}" };
    case "pi.memory":
      return { type: "window", windowSize: parameters.contextWindowLength ?? 5 };
    case "core.stickyNote":
      return { content: parameters.content ?? "", width: parameters.width ?? 240, height: parameters.height ?? 160, color: parameters.color ?? 1 };
    default:
      return parameters;
  }
}

/** Accepts a Pi Web workflow as is, or converts an n8n workflow (export or copied JSON). */
export function importWorkflow(input: unknown): ImportResult {
  if (!isRecord(input)) throw new Error("The file is not a workflow (a JSON object is expected)");
  const nodes = Array.isArray(input.nodes) ? input.nodes.filter(isRecord) : null;
  if (!nodes) throw new Error("The file has no nodes");
  const warnings: string[] = [];
  const isPiWeb = nodes.every((node) => typeof node.type === "string" && /^(core|pi)\./.test(node.type)) && (input.schemaVersion === 1 || nodes.length > 0);
  if (isPiWeb) return { workflow: { ...input, id: undefined, active: false }, warnings, native: true };
  const typeOf = new Map<string, string>();
  const converted = nodes.map((node) => {
    const name = String(node.name ?? "Node");
    const raw = String(node.type ?? "");
    const mapped = raw.startsWith(BASE) ? TYPE_MAP[raw.slice(BASE.length)] : raw.startsWith(LANGCHAIN) ? LANGCHAIN_MAP[raw.slice(LANGCHAIN.length)] : undefined;
    if (!mapped) {
      if (raw.startsWith(LANGCHAIN) && /lmChat|languageModel/i.test(raw)) {
        warnings.push(`"${name}" (${raw}) became a Pi Model sub-node: choose a model configured in Pi`);
        typeOf.set(name, "pi.model");
        return { id: typeof node.id === "string" ? node.id : newId(), name, type: "pi.model", typeVersion: 1, position: Array.isArray(node.position) ? node.position : [0, 0], parameters: {} };
      }
      warnings.push(`"${name}": ${raw || "a node"} has no counterpart in Pi Web; it stays as an unknown node`);
      typeOf.set(name, raw);
      // Pi Web's type versions are integers; n8n's are not always.
      return { ...node, name, typeVersion: Math.max(1, Math.floor(Number(node.typeVersion) || 1)) };
    }
    typeOf.set(name, mapped);
    if (isRecord(node.credentials) && Object.keys(node.credentials).length) warnings.push(`"${name}": create its credential in Pi Web and select it again`);
    return {
      id: typeof node.id === "string" && node.id ? node.id : newId(),
      name,
      type: mapped,
      typeVersion: 1,
      position: Array.isArray(node.position) ? node.position.slice(0, 2) : [0, 0],
      parameters: convertParameters(mapped, isRecord(node.parameters) ? node.parameters : {}, warnings, name),
      ...(node.disabled === true ? { disabled: true } : {}),
      ...(typeof node.notes === "string" ? { notes: node.notes } : {}),
      ...(node.notesInFlow === true ? { notesInFlow: true } : {}),
      ...(node.alwaysOutputData === true ? { alwaysOutputData: true } : {}),
      ...(node.executeOnce === true ? { executeOnce: true } : {}),
      ...(node.retryOnFail === true ? { retryOnFail: true, ...(typeof node.maxTries === "number" ? { maxTries: node.maxTries } : {}), ...(typeof node.waitBetweenTries === "number" ? { waitBetweenTries: node.waitBetweenTries } : {}) } : {}),
      ...(typeof node.onError === "string" && ["stopWorkflow", "continueRegularOutput", "continueErrorOutput"].includes(node.onError) ? { onError: node.onError } : {}),
      ...(typeof node.webhookId === "string" ? { webhookId: node.webhookId } : {}),
    };
  });
  // Connections keep their shape; n8n's AI connection types map onto the agent's ports.
  const connections: Json = {};
  if (isRecord(input.connections)) {
    for (const [source, byType] of Object.entries(input.connections)) {
      if (!isRecord(byType)) continue;
      const out: Json = {};
      for (const [type, outputs] of Object.entries(byType)) {
        const mappedType = type === "main" ? "main" : SUBNODE_CONNECTIONS[type];
        if (!mappedType) {
          warnings.push(`A ${type} connection from "${source}" has no counterpart and was dropped`);
          continue;
        }
        out[mappedType] = (Array.isArray(outputs) ? outputs : []).map((targets) => (Array.isArray(targets) ? targets : []).filter(isRecord).map((target) => ({ node: String(target.node), type: mappedType, index: typeof target.index === "number" ? target.index : 0 })));
      }
      if (Object.keys(out).length) connections[source] = out;
    }
  }
  const settings = isRecord(input.settings) ? input.settings : {};
  if (settings.errorWorkflow) warnings.push("The error workflow setting refers to an n8n workflow id; choose it again");
  return {
    workflow: {
      name: typeof input.name === "string" && input.name.trim() ? input.name : "Imported workflow",
      nodes: converted,
      connections,
      settings: {
        ...(typeof settings.timezone === "string" && settings.timezone !== "DEFAULT" ? { timezone: settings.timezone } : {}),
        ...(settings.saveManualExecutions !== undefined ? { saveManualExecutions: settings.saveManualExecutions === true } : {}),
        ...(settings.saveExecutionProgress !== undefined ? { saveExecutionProgress: settings.saveExecutionProgress === true } : {}),
        ...(typeof settings.executionTimeout === "number" && settings.executionTimeout > 0 ? { executionTimeout: settings.executionTimeout } : {}),
      },
      pinData: isRecord(input.pinData) ? input.pinData : {},
      tags: Array.isArray(input.tags) ? input.tags.map((tag) => (isRecord(tag) ? String(tag.name ?? "") : String(tag))).filter(Boolean) : [],
      meta: { importedFrom: "n8n" },
    },
    warnings,
    native: false,
  };
}

// ------------------------------------------------------------------ export (08 §2, P6)

const REVERSE_TYPES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(TYPE_MAP).map(([n8n, pi]) => [pi, `${BASE}${n8n}`])),
  ...Object.fromEntries(Object.entries(LANGCHAIN_MAP).map(([n8n, pi]) => [pi, `${LANGCHAIN}${n8n}`])),
  "pi.formTrigger": `${BASE}formTrigger`,
  "core.form": `${BASE}form`,
  "pi.chatTrigger": `${LANGCHAIN}chatTrigger`,
};
const REVERSE_CONNECTIONS: Record<string, string> = Object.fromEntries(Object.entries(SUBNODE_CONNECTIONS).map(([n8n, pi]) => [pi, n8n]));
const REVERSE_SCHEDULE: Record<string, string> = Object.fromEntries(Object.entries(SCHEDULE_FIELD).map(([n8n, pi]) => [pi, n8n]));

function exportParameters(type: string, parameters: Json): Json {
  switch (type) {
    case "pi.scheduleTrigger": {
      const rules = isRecord(parameters.rules) && Array.isArray(parameters.rules.rule) ? parameters.rules.rule as Json[] : [];
      return { rule: { interval: rules.map(({ interval, expression, ...rest }) => ({ ...rest, field: REVERSE_SCHEDULE[String(interval ?? "days")] ?? "days", ...(interval === "cron" ? { expression } : {}) })) } };
    }
    case "core.code": {
      const python = parameters.language === "python";
      const each = parameters.mode === "runOnceForEachItem";
      return { language: python ? "pythonNative" : "javaScript", mode: each ? "runOnceForEachItem" : "runOnceForAllItems", ...(python ? { pythonCode: parameters.pythonCode ?? "" } : { jsCode: (each ? parameters.jsCodeEach : parameters.jsCode) ?? "" }) };
    }
    case "pi.agent": {
      const limits = isRecord(parameters.limits) ? parameters.limits : {};
      return {
        promptType: parameters.promptSource === "define" ? "define" : "auto",
        text: parameters.prompt ?? "",
        options: {
          ...(parameters.systemPrompt ? { systemMessage: parameters.systemPrompt } : {}),
          ...(typeof limits.maxTurns === "number" ? { maxIterations: limits.maxTurns } : {}),
        },
      };
    }
    case "pi.outputParser":
      return parameters.schemaType === "manual" ? { schemaType: "manual", inputSchema: parameters.schema ?? "{}" } : { jsonSchemaExample: parameters.example ?? "{}" };
    case "pi.memory":
      return { contextWindowLength: parameters.windowSize ?? 5 };
    default:
      return parameters;
  }
}

/**
 * A workflow as n8n reads it: n8n type names where a counterpart exists (others keep their Pi Web
 * type and show as unknown there), n8n's sub-node ports, the parameters that differ converted
 * back; credentials only as { id, name }; no static data. Returns the types left without a counterpart.
 */
export function exportToN8n(workflow: { name: string; nodes: Json[]; connections: Json; settings?: Json; tags?: string[] }): { workflow: Json; unmapped: string[] } {
  const unmapped = new Set<string>();
  const nodes = workflow.nodes.map((node) => {
    const type = String(node.type);
    const mapped = REVERSE_TYPES[type];
    if (!mapped) unmapped.add(type);
    const credentials = isRecord(node.credentials)
      ? Object.fromEntries(Object.entries(node.credentials).map(([key, value]) => [key, isRecord(value) ? { id: value.id, name: value.name } : value]))
      : undefined;
    return {
      id: node.id,
      name: node.name,
      type: mapped ?? type,
      typeVersion: node.typeVersion ?? 1,
      position: node.position,
      parameters: exportParameters(type, isRecord(node.parameters) ? node.parameters : {}),
      ...(credentials ? { credentials } : {}),
      ...(node.disabled ? { disabled: true } : {}),
      ...(node.notes ? { notes: node.notes } : {}),
      ...(node.webhookId ? { webhookId: node.webhookId } : {}),
    };
  });
  const connections: Json = {};
  for (const [source, ports] of Object.entries(workflow.connections)) {
    if (!isRecord(ports)) continue;
    const out: Json = {};
    for (const [port, outputs] of Object.entries(ports)) {
      const name = REVERSE_CONNECTIONS[port] ?? port;
      out[name] = Array.isArray(outputs) ? outputs.map((list) => (Array.isArray(list) ? list.map((connection) => (isRecord(connection) ? { ...connection, type: REVERSE_CONNECTIONS[String(connection.type)] ?? connection.type } : connection)) : list)) : outputs;
    }
    connections[source] = out;
  }
  return {
    workflow: { name: workflow.name, nodes, connections, settings: { executionOrder: "v1" }, ...(workflow.tags?.length ? { tags: workflow.tags.map((name) => ({ name })) } : {}), meta: { exportedFrom: "pi-web" } },
    unmapped: [...unmapped].sort(),
  };
}
