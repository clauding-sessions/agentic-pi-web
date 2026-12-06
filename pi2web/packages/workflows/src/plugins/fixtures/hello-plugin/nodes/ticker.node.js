// A trigger: emits one item each time it is activated.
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
      // Once the workflow is active: an emit during activate() starts nothing.
      ctx.schedule(new Date(), () => void ctx.emit([{ json: { label: ctx.getNodeParameter("label", "tick") } }]));
      return { deactivate() {} };
    },
    async manualTrigger(ctx) {
      return [{ json: { label: ctx.getNodeParameter("label", "tick"), manual: true } }];
    },
  },
};

export default ticker;
