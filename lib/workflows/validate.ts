// [agentic-fork] Semantic checks of a workflow (01-data-model.md §2.3). Saving is allowed with
// errors; activating is not.

import { expressionSyntaxError } from "./expressions/parse";
import { buildGraph, reachableFrom } from "./graph";
import type { NodeProperty } from "./node-types";
import { isEmptyParameter, isExpressionValue, matchesDisplayOptions, withDefaults } from "./parameters";
import { isSubnodeType, isTriggerType, nodePorts, type NodeTypeRegistry } from "./registry";
import type { Issue, ParameterValue, WorkflowFile, WorkflowNode } from "./types";

export interface ValidationOptions {
  /** Extra per-node checks (e.g. agent profiles exist); see lib/workflows/nodes. */
  nodeChecks?: ((node: WorkflowNode, workflow: WorkflowFile) => Issue[])[];
  /** Activation turns `no_trigger` into an error. */
  forActivation?: boolean;
}

function collectExpressionIssues(node: WorkflowNode, value: ParameterValue | undefined, path: string, issues: Issue[]): void {
  if (typeof value === "string") {
    if (!isExpressionValue(value)) return;
    const message = expressionSyntaxError(value);
    if (message) {
      issues.push({ nodeName: node.name, parameter: path, severity: "error", code: "expression_syntax", message: `${path}: ${message}` });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((child, index) => collectExpressionIssues(node, child, `${path}[${index}]`, issues));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) collectExpressionIssues(node, child, path ? `${path}.${key}` : key, issues);
  }
}

function checkParameters(node: WorkflowNode, properties: readonly NodeProperty[], issues: Issue[]): void {
  const params = withDefaults(properties, node.parameters);
  for (const property of properties) {
    if (!matchesDisplayOptions(property.displayOptions, params)) continue;
    const value = params[property.name];
    if (property.required && isEmptyParameter(value)) {
      issues.push({ nodeName: node.name, parameter: property.name, severity: "error", code: "missing_required", message: `Parameter "${property.displayName}" is required` });
      continue;
    }
    if (property.noDataExpression === true && isExpressionValue(value)) {
      issues.push({ nodeName: node.name, parameter: property.name, severity: "error", code: "invalid_parameter", message: `"${property.displayName}" does not accept expressions` });
    }
    if (value === undefined || isExpressionValue(value)) continue;
    if (property.type === "options" && Array.isArray(property.options) && value !== null) {
      const allowed = property.options.filter((option) => "value" in option).map((option) => (option as { value: unknown }).value);
      if (allowed.length && !allowed.includes(value as never)) {
        issues.push({ nodeName: node.name, parameter: property.name, severity: "error", code: "invalid_parameter", message: `"${property.displayName}" has an invalid value` });
      }
    }
    if (property.type === "number" && value !== null && typeof value !== "number") {
      issues.push({ nodeName: node.name, parameter: property.name, severity: "error", code: "invalid_parameter", message: `"${property.displayName}" must be a number` });
    }
    if (property.type === "boolean" && typeof value !== "boolean") {
      issues.push({ nodeName: node.name, parameter: property.name, severity: "error", code: "invalid_parameter", message: `"${property.displayName}" must be true or false` });
    }
  }
  for (const [key, value] of Object.entries(node.parameters)) collectExpressionIssues(node, value, key, issues);
}

export function validateWorkflow(workflow: WorkflowFile, registry: NodeTypeRegistry, options: ValidationOptions = {}): Issue[] {
  const issues: Issue[] = [];
  const names = new Set<string>();
  for (const node of workflow.nodes) {
    if (names.has(node.name)) {
      issues.push({ nodeName: node.name, severity: "error", code: "duplicate_node_name", message: `Node name "${node.name}" is used twice` });
    }
    names.add(node.name);
    if (node.name.startsWith(".")) {
      issues.push({ nodeName: node.name, severity: "error", code: "invalid_parameter", message: "Node names must not start with \".\"" });
    }
  }

  const graph = buildGraph(workflow);
  for (const edge of graph.dangling) {
    issues.push({ nodeName: edge.source, severity: "error", code: "dangling_connection", message: `Connection from "${edge.source}" to "${edge.target}" points to a missing node` });
  }

  const triggers: string[] = [];
  for (const node of workflow.nodes) {
    const registered = registry.get(node.type);
    if (!registered) {
      issues.push({ nodeName: node.name, severity: "error", code: "unknown_node_type", message: `Unknown node type "${node.type}"` });
      continue;
    }
    const definition = registered.definition;
    if (!definition.versions.includes(node.typeVersion)) {
      issues.push({ nodeName: node.name, severity: "error", code: "invalid_parameter", message: `Version ${node.typeVersion} of "${node.type}" is not supported` });
    }
    if (isTriggerType(registered) && !node.disabled) triggers.push(node.name);
    checkParameters(node, definition.properties, issues);
    for (const check of options.nodeChecks ?? []) issues.push(...check(node, workflow));

    const ports = nodePorts(definition, node);
    // Outgoing main connections must fit the declared outputs.
    const mainOutputs = ports.outputs.filter((port) => port.type === "main").length;
    for (const [outputIndex, targets] of (workflow.connections[node.name]?.main ?? []).entries()) {
      if (!targets?.length) continue;
      if (outputIndex >= mainOutputs) {
        issues.push({ nodeName: node.name, severity: "error", code: "dangling_connection", message: `"${node.name}" has no output ${outputIndex}` });
      }
      for (const target of targets) {
        const targetNode = graph.nodes.get(target.node);
        const targetType = targetNode ? registry.get(targetNode.type) : undefined;
        if (!targetNode || !targetType) continue;
        const inputs = nodePorts(targetType.definition, targetNode).inputs.filter((port) => port.type === "main").length;
        if (target.index >= inputs) {
          issues.push({ nodeName: node.name, severity: "error", code: "dangling_connection", message: `"${target.node}" has no input ${target.index}` });
        }
      }
    }

    // Sub-node cardinality on a root's ports.
    const bindings = graph.subNodes.get(node.name);
    for (const port of ports.inputs) {
      if (port.type === "main") continue;
      const connected = bindings?.get(port.type) ?? [];
      if (port.maxConnections !== undefined && connected.length > port.maxConnections) {
        issues.push({ nodeName: node.name, severity: "error", code: "subnode_cardinality", message: `"${node.name}" accepts at most ${port.maxConnections} ${port.displayName ?? port.type} connection(s)` });
      }
      if (port.required && connected.length === 0) {
        issues.push({ nodeName: node.name, severity: "error", code: "missing_required", message: `"${node.name}" needs a ${port.displayName ?? port.type}` });
      }
    }
    for (const [type, connected] of bindings ?? []) {
      if (!ports.inputs.some((port) => port.type === type)) {
        issues.push({ nodeName: node.name, severity: "error", code: "dangling_connection", message: `"${node.name}" does not accept ${type} connections (${connected.join(", ")})` });
      }
    }
    if (isSubnodeType(registered) && !graph.roots.has(node.name)) {
      issues.push({ nodeName: node.name, severity: "warning", code: "subnode_unconnected", message: `"${node.name}" is not connected to a node that uses it` });
    }
  }

  if (triggers.length === 0) {
    issues.push({ severity: options.forActivation ? "error" : "warning", code: "no_trigger", message: "The workflow has no trigger" });
  } else {
    const reachable = reachableFrom(graph, triggers);
    for (const node of workflow.nodes) {
      const registered = registry.get(node.type);
      if (!registered || isSubnodeType(registered) || node.type === "core.stickyNote") continue;
      if (!reachable.has(node.name)) {
        issues.push({ nodeName: node.name, severity: "warning", code: "unreachable_node", message: `"${node.name}" is not reachable from a trigger` });
      }
    }
  }
  return issues;
}

export function hasErrors(issues: readonly Issue[]): boolean {
  return issues.some((issue) => issue.severity === "error");
}
