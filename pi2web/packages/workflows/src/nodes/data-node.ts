// The shape every data node shares: one main input, one main output, group "transform".
import type { NodeProperty, NodeType } from "../node-types.ts";

export const transform = (name: string, displayName: string, description: string, aliases: string[], properties: NodeProperty[], execute: NodeType["execute"], icon = "builtin:pencil"): NodeType => ({
  apiVersion: 1,
  name,
  displayName,
  description,
  icon,
  group: ["transform"],
  aliases,
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties,
  ...(execute ? { execute } : {}),
});
