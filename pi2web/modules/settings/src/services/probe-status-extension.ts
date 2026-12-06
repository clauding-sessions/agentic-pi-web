// Loaded into the model test's pi (`-e`, model-probe.ts): pi's
// `after_provider_response` gives each HTTP status of the provider's
// responses, retried attempts included; the last one is written into the
// probe's private agent dir, where the test reads it. pi prints no status.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const PROBE_STATUS_FILE = "http-status";

interface ProbeApi {
  on(event: "after_provider_response", handler: (event: { status?: unknown }) => void): void;
}

export default function probeStatus(pi: ProbeApi): void {
  const dir = process.env.PI_CODING_AGENT_DIR;
  if (!dir) return;
  pi.on("after_provider_response", (event) => {
    if (typeof event.status === "number" && Number.isInteger(event.status)) writeFileSync(join(dir, PROBE_STATUS_FILE), String(event.status), { mode: 0o600 });
  });
}
