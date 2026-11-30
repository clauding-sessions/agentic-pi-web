// [agentic-fork] P0 core nodes: Manual Trigger, No Operation, If (05-core-nodes.md, 07-triggers.md §2).

import type { NodeType } from "../node-types";
import type { Item } from "../types";
import { EMPTY_CONDITION_GROUP, evaluateConditionGroup, type ConditionGroup } from "./conditions";

export const manualTrigger: NodeType = {
  apiVersion: 1,
  name: "manualTrigger",
  displayName: "Manual Trigger",
  description: "Runs the workflow when you click Execute workflow",
  icon: "builtin:mouse-pointer-click",
  group: ["trigger"],
  aliases: ["manual", "click", "start"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [],
  trigger: {
    manualOnly: true,
    async manualTrigger() {
      return [{ json: {} }];
    },
  },
};

export const noOp: NodeType = {
  apiVersion: 1,
  name: "noOp",
  displayName: "No Operation, do nothing",
  description: "Passes items through unchanged",
  icon: "builtin:arrow-right",
  group: ["core"],
  aliases: ["nothing", "noop", "pass"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [],
  async execute(ctx) {
    return [ctx.getInputData()];
  },
};

export const ifNode: NodeType = {
  apiVersion: 1,
  name: "if",
  displayName: "If",
  description: "Routes items to true or false depending on conditions",
  icon: "builtin:split",
  group: ["flow"],
  aliases: ["condition", "branch", "compare"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main", displayName: "true" }, { type: "main", displayName: "false" }],
  outputNames: ["true", "false"],
  properties: [
    {
      name: "conditions",
      displayName: "Conditions",
      type: "filter",
      default: EMPTY_CONDITION_GROUP as never,
    },
  ],
  async execute(ctx) {
    const items = ctx.getInputData();
    const trueItems: Item[] = [];
    const falseItems: Item[] = [];
    items.forEach((item, itemIndex) => {
      try {
        const group = ctx.getNodeParameter<ConditionGroup>("conditions", itemIndex);
        (evaluateConditionGroup(group) ? trueItems : falseItems).push({ ...item, pairedItem: { item: itemIndex } });
      } catch (error) {
        if (error && typeof error === "object") (error as { itemIndex?: number }).itemIndex = itemIndex;
        throw error;
      }
    });
    return [trueItems, falseItems];
  },
};
