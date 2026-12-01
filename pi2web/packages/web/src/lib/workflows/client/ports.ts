// [agentic-fork] A node's ports on the canvas. Static ports come from the catalog; nodes whose type
// computes ports from parameters (`dynamicPorts`, e.g. Merge's number of inputs) use the ports the
// server resolved in the last validation (POST /api/workflows/validate → `ports`), so the rule
// stays in one place, the node type itself. `continueErrorOutput` adds the Error output (02 §8).

import type { PortSpec, NodeTypeDescription } from "../node-types";
import type { WorkflowNode } from "../types";

export interface ResolvedPorts {
  inputs: PortSpec[];
  outputs: PortSpec[];
  outputNames: string[];
}

export type ServerPorts = Record<string, ResolvedPorts>;

const UNKNOWN_TYPE_PORTS: ResolvedPorts = { inputs: [{ type: "main" }], outputs: [{ type: "main" }], outputNames: [] };

export function resolveNodePorts(node: Pick<WorkflowNode, "name" | "onError">, description: NodeTypeDescription | undefined, serverPorts?: ServerPorts): ResolvedPorts {
  if (!description) return UNKNOWN_TYPE_PORTS;
  const base = description.dynamicPorts && serverPorts?.[node.name]
    ? serverPorts[node.name]
    : { inputs: description.inputs, outputs: description.outputs, outputNames: description.outputNames };
  const outputs = base.outputs.filter((port) => !(port.type === "main" && port.displayName === "Error" && node.onError !== "continueErrorOutput"));
  const hasError = outputs.some((port) => port.type === "main" && port.displayName === "Error");
  if (node.onError === "continueErrorOutput" && !hasError && outputs.some((port) => port.type === "main")) {
    return { ...base, outputs: [...outputs, { type: "main", displayName: "Error" }] };
  }
  return { ...base, outputs };
}

export function mainInputs(ports: ResolvedPorts): PortSpec[] {
  return ports.inputs.filter((port) => port.type === "main");
}

export function mainOutputs(ports: ResolvedPorts): PortSpec[] {
  return ports.outputs.filter((port) => port.type === "main");
}

/** Label of main output `index`: outputNames, then the port's displayName. */
export function outputLabel(ports: ResolvedPorts, index: number): string | undefined {
  const outputs = mainOutputs(ports);
  if (outputs.length < 2) return outputs[index]?.displayName === "Error" ? "Error" : undefined;
  return outputs[index]?.displayName === "Error" ? "Error" : ports.outputNames[index] ?? outputs[index]?.displayName;
}
