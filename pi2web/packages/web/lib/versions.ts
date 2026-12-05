// Pi2Web's own version, fixed at build time. pi's version is the server's
// (lib/api/status.ts, hooks/usePiVersion.ts).
export const APP_VERSION: string = typeof __P2W_VERSION__ === "string" ? __P2W_VERSION__ : "0.0.0";
