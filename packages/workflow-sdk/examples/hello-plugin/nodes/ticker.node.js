// A trigger: emits one item when it is activated, and counts its activations (for the tests).
/** @type {import("../../../src/types").NodeType} */
const ticker = {
  apiVersion: 1,
  name: "ticker",
  displayName: "Ticker",
  description: "Starts the workflow when it is activated",
  icon: "builtin:clock",
  group: ["trigger"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [{ name: "label", displayName: "Label", type: "string", default: "tick" }],
  trigger: {
    async activate(ctx) {
      globalThis.__helloTickerActivations = (globalThis.__helloTickerActivations ?? 0) + 1;
      await ctx.emit([{ json: { label: ctx.getNodeParameter("label", "tick") } }]);
      return { deactivate() {} };
    },
    async manualTrigger(ctx) {
      return [{ json: { label: ctx.getNodeParameter("label", "tick"), manual: true } }];
    },
  },
};

export default ticker;
