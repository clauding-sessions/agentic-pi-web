// [agentic-fork] Sticky Note · core.stickyNote (05-core-nodes.md P1): no ports, never executed;
// the canvas draws it behind the nodes. `color` 1..7 maps to theme tokens (D10).

import type { NodeType } from "../node-types";

export const STICKY_NOTE_TYPE = "core.stickyNote";

export const stickyNote: NodeType = {
  apiVersion: 1,
  name: "stickyNote",
  displayName: "Sticky Note",
  description: "A note on the canvas; it is never executed",
  icon: "builtin:sticky-note",
  group: ["core"],
  aliases: ["note", "comment", "sticky", "text"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [],
  properties: [
    { name: "content", displayName: "Content", type: "string", default: "## Note\nDouble-click to edit", typeOptions: { rows: 6, editor: "markdown" } },
    { name: "width", displayName: "Width", type: "number", default: 240, typeOptions: { minValue: 120, maxValue: 2000 } },
    { name: "height", displayName: "Height", type: "number", default: 160, typeOptions: { minValue: 80, maxValue: 2000 } },
    { name: "color", displayName: "Color", type: "number", default: 1, typeOptions: { minValue: 1, maxValue: 7 } },
  ],
};
