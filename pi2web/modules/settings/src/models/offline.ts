// PI_OFFLINE: pi's switch for "no network requests", read here for Pi2Web's own requests
// (model catalogs, plugin and app update checks).

/** Whether PI_OFFLINE is set to `1`, `true` or `yes` (any case). */
export function isOffline(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["1", "true", "yes"].includes((env.PI_OFFLINE ?? "").trim().toLowerCase());
}
