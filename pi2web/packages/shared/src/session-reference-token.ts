// The composer's # session reference as the server expands it: the token
// `[title](#session:<id>)` the browser writes into a message, and the tag of
// the block the server writes in its place. Browser and server share both.
// The id is a session's uuid, or a remote PC's session as the orchestrator
// names it (`remote.<deviceId>.<uuid>`, remote-ids.ts; T12.4/6).

export const SESSION_REFERENCE_TOKEN_RE =
  /\[([^\]\r\n]*)\]\(#session:((?:remote\.d-[\w-]{12}\.)?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\)/g;

/** The element name the expanded block opens and closes with. */
export const SESSION_REFERENCE_TAG = "session-reference";
