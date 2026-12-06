// Sensitive places inside granted folders (T8.1/8). Files that run outside
// the sandbox later (shell start files, autostart entries, git's and npm's
// config, which name programs), keys and `~/.local/bin` stay read-only inside
// a folder granted for writing; folders of service sockets (Docker's, the
// session bus, agents) stay hidden inside any granted folder, since a socket
// connects even on a read-only mount. Settings › Sandbox can free single ones
// (`writableSensitive`).
import { join } from "node:path";
import type { SandboxPlatform } from "./policy.ts";

export type SensitiveKind = "readOnly" | "socket";

export interface SensitivePath {
  path: string;
  kind: SensitiveKind;
}

const HOME_READ_ONLY: readonly string[] = [
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".bash_logout",
  ".profile",
  ".zshrc",
  ".zprofile",
  ".zshenv",
  ".zlogin",
  ".zlogout",
  ".xprofile",
  ".xsessionrc",
  ".xinitrc",
  ".pam_environment",
  ".gitconfig",
  ".npmrc",
  ".ssh",
  ".gnupg",
  ".config/fish",
  ".config/autostart",
  ".config/systemd",
  ".config/environment.d",
  ".config/git",
  ".local/bin",
  ".local/share/applications",
];
const HOME_READ_ONLY_DARWIN: readonly string[] = ["Library/LaunchAgents"];
/** Docker Desktop keeps its socket under the home. */
const HOME_SOCKETS: readonly string[] = [".docker"];
const SYSTEM_SOCKETS: Record<SandboxPlatform, readonly string[]> = {
  linux: ["/run", "/var/run"],
  darwin: ["/private/var/run"],
};

/** The sensitive places for a user's home, as written (the policy resolves their links). */
export function sensitivePaths(home: string, platform: SandboxPlatform): SensitivePath[] {
  const readOnly = [...HOME_READ_ONLY, ...(platform === "darwin" ? HOME_READ_ONLY_DARWIN : [])].map((name) => join(home, name));
  const sockets = [...HOME_SOCKETS.map((name) => join(home, name)), ...SYSTEM_SOCKETS[platform]];
  return [...readOnly.map((path) => ({ path, kind: "readOnly" as const })), ...sockets.map((path) => ({ path, kind: "socket" as const }))];
}
