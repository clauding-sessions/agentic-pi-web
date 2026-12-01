// Types only. The server side of this file lives in the terminal module (T5.3); the web app needs just these shapes.

export type TerminalEvent =
  | { type: "output"; data: string; offset: number; reset?: boolean }
  | { type: "exit"; exitCode: number }
  | { type: "closed" };
