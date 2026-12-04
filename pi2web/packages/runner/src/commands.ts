// Which of pi's RPC commands the orchestrator may send (protocol: "the runner
// decides which commands it passes on"). Session work passes unchanged; what
// names a path pi would open or write outside the session (switch_session,
// export_html, a new session's parentSession) does not: the orchestrator
// opens another session with `session.start`, inside the allowed folders.
// Unknown commands are refused too: a newer pi's command passes only once it
// is listed here.

/** Commands that act on the session: audited (type only, never content). */
export const ACTING_COMMANDS: ReadonlySet<string> = new Set([
  "prompt", "steer", "follow_up", "abort", "bash", "abort_bash", "new_session", "fork", "clone", "compact",
  "set_model", "cycle_model", "set_thinking_level", "cycle_thinking_level", "set_session_name", "extension_ui_response",
]);

const READING = [
  "get_state", "get_messages", "get_available_models", "get_available_thinking_levels", "get_session_stats",
  "get_fork_messages", "get_entries", "get_tree", "get_last_assistant_text", "get_commands",
];
const SETTINGS = ["clear_queue", "set_steering_mode", "set_follow_up_mode", "set_auto_compaction", "set_auto_retry", "abort_retry"];

const ALLOWED: ReadonlySet<string> = new Set([...ACTING_COMMANDS, ...READING, ...SETTINGS]);

/** Ids the runner uses for its own commands; the orchestrator's must not collide with them. */
export const RUNNER_ID_PREFIX = "p2w-runner-";

/** Why the command may not reach pi, or undefined when it may. */
export function refuseCommand(frame: { type: string } & Record<string, unknown>): string | undefined {
  if (!ALLOWED.has(frame.type)) return `The runner does not pass ${frame.type} on to pi.`;
  if (typeof frame.id === "string" && frame.id.startsWith(RUNNER_ID_PREFIX)) return "Command ids starting with p2w-runner- are the runner's own.";
  if (frame.type === "new_session" && frame.parentSession !== undefined) return "The runner does not pass a parent session path on to pi.";
  return undefined;
}
