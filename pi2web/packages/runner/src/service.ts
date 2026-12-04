// The service templates (templates/), filled in for this machine: the node
// binary, this command, the runner's folder and the PATH it finds pi on. The
// runner runs as the user who installs it, never as root.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type ServiceKind = "systemd" | "launchd";

export interface ServiceValues {
  node: string;
  cli: string;
  dir: string;
  path: string;
}

const TEMPLATES: Record<ServiceKind, string> = { systemd: "pi2web-runner.service", launchd: "dev.pi2web.runner.plist" };

/** systemd: one word, quoted, with its escapes; `%` would be a specifier. */
function systemdQuote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
}

function xml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// eslint-disable-next-line no-control-regex -- a value with one cannot be written into a unit
const CONTROL = /[\u0000-\u001f\u007f]/;

export function renderService(kind: ServiceKind, values: ServiceValues): string {
  for (const value of Object.values(values)) if (CONTROL.test(value)) throw new Error("A path holds a control character.");
  const template = readFileSync(fileURLToPath(new URL(`../templates/${TEMPLATES[kind]}`, import.meta.url)), "utf8");
  const fill: Record<string, string> =
    kind === "systemd"
      ? {
          NODE: systemdQuote(values.node),
          CLI: systemdQuote(values.cli),
          ENV_DIR: systemdQuote(`P2W_RUNNER_DIR=${values.dir}`),
          ENV_PATH: systemdQuote(`PATH=${values.path}`),
        }
      : { NODE: xml(values.node), CLI: xml(values.cli), DIR: xml(values.dir), PATH: xml(values.path), LOG: xml(join(values.dir, "runner.log")) };
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, name: string) => fill[name] ?? "");
}
