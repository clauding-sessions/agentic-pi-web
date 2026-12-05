// Settings › Agents: every profile source of a folder, shadowed ones
// included; saving, switching and deleting a global or project profile. A
// built-in is switched off by name in agents/settings.json.
import { readSubagentSettings, writeDisabledBuiltIn } from "@pi2web/pi-config";
import { ServiceError } from "@pi2web/server";
import { deleteProfile, ProfileError, saveProfile, type ProfileInput } from "./profile-save.ts";
import { listProfileSources, type ProfileSource, type SubagentWritableScope } from "./profiles.ts";

/** A built-in's switch, the built-in list and a malformed settings file read as no switch. */
export async function profileSource(agentDir: string): Promise<ProfileSource> {
  const settings = await readSubagentSettings(agentDir).catch(() => undefined);
  return { agentDir, disabledBuiltIns: settings?.disabledBuiltIns ?? [] };
}

export class ProfileService {
  readonly #agentDir: string;

  constructor(agentDir: string) {
    this.#agentDir = agentDir;
  }

  async list(cwd: string) {
    return listProfileSources(await profileSource(this.#agentDir), cwd);
  }

  save(cwd: string, scope: SubagentWritableScope, profile: ProfileInput) {
    return refused(() => saveProfile(this.#agentDir, cwd, scope, profile));
  }

  /** Switches a profile on or off: a built-in by name in the settings file, any other in its own file. */
  async setEnabled(cwd: string, scope: "builtin" | SubagentWritableScope, name: string, enabled: boolean) {
    const source = (await this.list(cwd)).find((p) => p.scope === scope && p.name.toLowerCase() === name.toLowerCase());
    if (!source) throw new ServiceError("not_found", "Agent profile not found");
    if (scope === "builtin") {
      await writeDisabledBuiltIn(this.#agentDir, source.name, !enabled);
      return { ...source, enabled };
    }
    const input: ProfileInput & { scope?: unknown; filePath?: unknown } = { ...source, enabled };
    delete input.scope;
    delete input.filePath;
    return this.save(cwd, scope, input);
  }

  delete(cwd: string, scope: SubagentWritableScope, name: string): Promise<void> {
    return refused(() => deleteProfile(this.#agentDir, cwd, scope, name));
  }
}

/** A profile the files refuse (a bad name, a clash) is the user's to fix. */
async function refused<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProfileError) throw new ServiceError("invalid", error.message);
    throw error;
  }
}
