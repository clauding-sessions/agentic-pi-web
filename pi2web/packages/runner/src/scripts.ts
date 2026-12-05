// The maintenance scripts (PLAN §7.8), filled in by the orchestrator:
// `install-runner.sh` and `update-runner.sh` carry the runner archive
// (archive.ts) with its SHA-256; `update-pi.sh` names pi's version and the
// SHA-256 of its npm package. The same scripts run by hand on the remote PC
// and, with remote maintenance on, by the runner itself (`--from-runner`).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { RunnerArchive } from "./archive.ts";

/** Node.js the runner needs (package.json `engines` of Pi2Web). */
export const MIN_NODE = "22.19.0";

export const SCRIPT_NAMES = ["install-runner.sh", "update-runner.sh", "update-pi.sh"] as const;
export type ScriptName = (typeof SCRIPT_NAMES)[number];

export interface Script {
  name: ScriptName;
  /** The version the script installs. */
  version: string;
  bytes: Buffer;
  sha256: string;
}

/** What may stand between single quotes in a script: a version, a checksum. */
const SAFE = /^[\w.+-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;

function template(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../templates/${name}`, import.meta.url)), "utf8");
}

function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{([A-Z_0-9]+)\}\}/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`No value for ${key}.`);
    return value;
  });
}

function script(name: ScriptName, version: string, text: string): Script {
  const bytes = Buffer.from(text, "utf8");
  return { name, version, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** Base64 in lines of 76 characters, as the script's tail. */
function base64Lines(bytes: Buffer): string {
  const text = bytes.toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += 76) lines.push(text.slice(i, i + 76));
  return `${lines.join("\n")}\n`;
}

export function runnerScript(name: "install-runner.sh" | "update-runner.sh", archive: RunnerArchive): Script {
  if (!SAFE.test(archive.version) || !SHA256.test(archive.sha256)) throw new Error("Invalid runner version or checksum.");
  const text = fill(template("runner-install.sh"), {
    SCRIPT: name,
    MODE: name === "install-runner.sh" ? "install" : "update",
    VERSION: archive.version,
    SHA256: archive.sha256,
    MIN_NODE,
  });
  return script(name, archive.version, text + base64Lines(archive.bytes));
}

export function piScript(pi: { version: string; sha256: string }): Script {
  if (!SAFE.test(pi.version) || !SHA256.test(pi.sha256)) throw new Error("Invalid pi version or checksum.");
  return script("update-pi.sh", pi.version, fill(template("update-pi.sh"), { PI_VERSION: pi.version, PI_SHA256: pi.sha256 }));
}
