/* global process -- the probe reports which process it runs in */
// A node for the plugin process's tests (T9.5/3): it reports where it runs,
// uses parameters, expressions, static data and hints, has ports computed from
// its parameters, and can crash, loop, fail or wait on request.
const probe = {
  apiVersion: 1,
  name: "probe",
  displayName: "Probe",
  description: "Tests the plugin process",
  icon: "builtin:code",
  group: ["transform"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: (params) => {
    if (params.mode === "loopPorts") for (;;) { /* stuck */ }
    return Array.from({ length: Number(params.branches) || 1 }, () => ({ type: "main" }));
  },
  outputNames: (params) => Array.from({ length: Number(params.branches) || 1 }, (_, index) => `branch ${index + 1}`),
  properties: [
    { name: "text", displayName: "Text", type: "string", default: "" },
    { name: "branches", displayName: "Branches", type: "number", default: 1 },
    { name: "mode", displayName: "Mode", type: "string", default: "normal" },
  ],
  credentials: [{ name: "probe.probeApi", required: false }],
  async execute(ctx) {
    const mode = ctx.getNodeParameter("mode", 0);
    if (mode === "crash") process.exit(7);
    if (mode === "loop") for (;;) { /* stuck */ }
    if (mode === "fail") throw Object.assign(new Error("probe failed"), { code: "probe_failed", itemIndex: 0 });
    if (mode === "wait" && !ctx.getResumeData()) ctx.putExecutionToWait({ waitTill: new Date(Date.now() + 60_000).toISOString(), reason: "probe" });
    const counter = ctx.getStaticData("global");
    counter.runs = (counter.runs ?? 0) + 1;
    ctx.addHint("probed");
    const items = ctx.getInputData().map((item, index) => ({
      json: { text: ctx.getNodeParameter("text", index), sum: ctx.evaluateExpression("={{ 1 + 1 }}", index), runs: counter.runs, pid: process.pid, secret: process.env.P2W_PROBE_SECRET ?? null, resumed: Boolean(ctx.getResumeData()) },
    }));
    const branches = Number(ctx.getNodeParameter("branches", 0)) || 1;
    return [items, ...Array.from({ length: branches - 1 }, () => [])];
  },
};

export default probe;
