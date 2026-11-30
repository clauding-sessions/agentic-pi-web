// pi extension used by the integration tests: `/p2w-ask` opens a select
// dialog and reports the answer as a notification.
interface Ui {
  select(title: string, options: string[]): Promise<string | undefined>;
  notify(message: string, type?: "info" | "warning" | "error"): void;
}
interface Api {
  registerCommand(name: string, spec: { description: string; handler: (args: string, ctx: { ui: Ui }) => Promise<void> }): void;
}

export default function (pi: Api): void {
  pi.registerCommand("p2w-ask", {
    description: "Ask a question (test)",
    handler: async (_args, ctx) => {
      const answer = await ctx.ui.select("Pick one", ["Alpha", "Beta"]);
      ctx.ui.notify(`picked ${answer ?? "nothing"}`, "info");
    },
  });
}
