// How the server tells one pi process where its bridge connects: two
// environment variables, set for that process only. The extension removes
// them from its environment at load, so commands pi runs do not inherit them.
export const BRIDGE_SOCKET_ENV = "P2W_BRIDGE_SOCKET";
export const BRIDGE_TOKEN_ENV = "P2W_BRIDGE_TOKEN";
