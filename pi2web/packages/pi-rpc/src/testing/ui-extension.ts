// pi extension for the Extension-UI acceptance test: `/p2w-ui` asks through
// every dialog, then reports the answers through every fire-and-forget method.
// A session_start status shows what a page that connects later must still see.
interface Ui {
  select(title: string, options: string[]): Promise<string | undefined>;
  confirm(title: string, message: string): Promise<boolean>;
  input(title: string, placeholder?: string): Promise<string | undefined>;
  editor(title: string, prefill?: string): Promise<string | undefined>;
  notify(message: string, type?: "info" | "warning" | "error"): void;
  setStatus(key: string, text: string | undefined): void;
  setWidget(key: string, lines: string[] | undefined, options?: { placement?: "aboveEditor" | "belowEditor" }): void;
  setTitle(title: string): void;
  setEditorText(text: string): void;
}
interface Api {
  on(event: "session_start", handler: (event: unknown, ctx: { ui: Ui }) => Promise<void>): void;
  registerCommand(name: string, spec: { description: string; handler: (args: string, ctx: { ui: Ui }) => Promise<void> }): void;
}

export default function (pi: Api): void {
  pi.on("session_start", async (_event, ctx) => {
    ctx.ui.setStatus("p2w-start", "ready from start");
  });
  pi.registerCommand("p2w-ui", {
    description: "Every extension UI method (test)",
    handler: async (_args, ctx) => {
      const pick = await ctx.ui.select("Pick a color", ["Red", "Green"]);
      const sure = await ctx.ui.confirm("Really?", "Go on with the test");
      const name = await ctx.ui.input("Your name", "type a name");
      const note = await ctx.ui.editor("A note", "draft note");
      ctx.ui.setStatus("p2w", `status ${pick ?? "-"}`);
      ctx.ui.setWidget("p2w", [`widget ${name ?? "-"}`]);
      ctx.ui.setTitle("P2W title");
      ctx.ui.notify(`answers: ${pick} ${sure} ${name} ${note?.trim()}`, "info");
      ctx.ui.setEditorText("text from the extension");
    },
  });
}
