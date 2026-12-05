// Send and Wait for Approval: a push with a page to approve or reject, then the matching output.
import { workflowHost } from "../host.ts";
import type { NodeType } from "../node-types.ts";

const APPROVAL_UNIT_MS: Record<string, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

/** Send and Wait for Approval (05, human in the loop): a push with a page to approve or reject; two outputs. */
export const approvalNode: NodeType = {
  apiVersion: 1,
  name: "approval",
  displayName: "Send and Wait for Approval",
  description: "Asks a person to approve or reject, then goes on on the matching output",
  icon: "builtin:check",
  group: ["human"],
  aliases: ["approval", "approve", "human in the loop", "confirm", "review", "sign off"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }, { type: "main" }],
  outputNames: ["approved", "rejected"],
  properties: [
    { name: "title", displayName: "Title", type: "string", default: "Approval needed" },
    { name: "message", displayName: "Message", type: "string", default: "", typeOptions: { rows: 4 }, placeholder: "What should be approved?" },
    { name: "approveLabel", displayName: "Approve button", type: "string", default: "Approve" },
    { name: "rejectLabel", displayName: "Reject button", type: "string", default: "Reject" },
    { name: "sendPush", displayName: "Send a push notification with the link", type: "boolean", default: true, hint: "The link is also $execution.resumeFormUrl, to send it another way" },
    { name: "limitWaitTime", displayName: "Limit the wait time", type: "boolean", default: false },
    { name: "resumeAmount", displayName: "Reject after", type: "number", default: 1, displayOptions: { show: { limitWaitTime: [true] } } },
    { name: "resumeUnit", displayName: "Unit", type: "options", default: "days", displayOptions: { show: { limitWaitTime: [true] } }, options: [
      { name: "Minutes", value: "minutes" },
      { name: "Hours", value: "hours" },
      { name: "Days", value: "days" },
    ] },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const resumed = ctx.getResumeData();
    if (resumed) {
      const decision = resumed.timeout ? "timeout" : String(resumed.items?.[0]?.json.__decision ?? "");
      const approved = decision === "approve";
      const out = items.map((item, index) => ({ json: { ...item.json, approved, decision, decidedAt: new Date().toISOString() }, pairedItem: { item: index } }));
      return approved ? [out, []] : [[], out];
    }
    if (ctx.execution.dryRun) return [items.map((item, index) => ({ json: { ...item.json, approved: true, decision: "dryRun" }, pairedItem: { item: index } })), []];
    const title = String(ctx.getNodeParameter<string>("title", 0, "Approval needed")).trim() || "Approval needed";
    const message = String(ctx.getNodeParameter<string>("message", 0, ""));
    if (ctx.getNodeParameter<boolean>("sendPush", 0, true) && ctx.execution.resumeFormUrl) {
      const { notify } = workflowHost();
      const delivered = notify ? await notify({ title, body: message.slice(0, 300) || ctx.workflow.name, url: ctx.execution.resumeFormUrl, tag: `pi-approval:${ctx.execution.id}:${ctx.node.name}` }) : 0;
      if (delivered === 0) ctx.addHint("No device receives push notifications yet; send $execution.resumeFormUrl another way", "warning");
      if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(ctx.execution.resumeFormUrl)) ctx.addHint("The link points to this computer only: set the public URL in Workflows › Settings (or P2W_PUBLIC_URL) so it opens on other devices", "warning");
    }
    const limit = ctx.getNodeParameter<boolean>("limitWaitTime", 0, false);
    const amount = Math.max(0, Number(ctx.getNodeParameter<number>("resumeAmount", 0, 1)));
    const unit = APPROVAL_UNIT_MS[ctx.getNodeParameter<string>("resumeUnit", 0, "days")] ?? 86_400_000;
    return ctx.putExecutionToWait({
      ...(limit ? { waitTill: new Date(Date.now() + amount * unit).toISOString() } : {}),
      webhook: { method: "POST", responseMode: "lastNode" },
      form: {
        title,
        ...(message ? { description: message } : {}),
        buttonLabel: String(ctx.getNodeParameter<string>("approveLabel", 0, "Approve")),
        fields: [],
        buttons: [
          { label: String(ctx.getNodeParameter<string>("approveLabel", 0, "Approve")) || "Approve", value: "approve" },
          { label: String(ctx.getNodeParameter<string>("rejectLabel", 0, "Reject")) || "Reject", value: "reject" },
        ],
      },
      reason: "approval",
    });
  },
};
