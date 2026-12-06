// pi's ModelRuntime for what the registry an extension sees does not offer
// (T14.3): logins (auth-login.ts) and the list of every provider pi knows,
// also one whose catalog is empty until a login. One runtime per pi process,
// created on first use from pi's own files (auth.json, models.json and the
// stored catalogs of pi's agent folder), without fetching anything.
import { join } from "node:path";
import type { LoginRuntime } from "./auth-login.ts";
import { importPiSdk } from "./pi-sdk.ts";

export interface PiRuntime extends LoginRuntime {
  getProviders(): readonly { id: string }[];
}

interface RuntimeSdk {
  VERSION: string;
  getAgentDir(): string;
  ModelRuntime: { create(options: { authPath: string; modelsPath: string; refreshOnCreate: boolean }): Promise<PiRuntime> };
  SettingsManager: { create(cwd: string, agentDir: string): { getOrCreateDeviceId(): string } };
}

let created: Promise<{ runtime: PiRuntime; sdk: RuntimeSdk }> | undefined;

function load() {
  created ??= importPiSdk<RuntimeSdk>().then(async (sdk) => {
    const dir = sdk.getAgentDir();
    const runtime = await sdk.ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json"), refreshOnCreate: false });
    return { runtime, sdk };
  });
  // A failed start is tried again on the next use.
  created.catch(() => (created = undefined));
  return created;
}

export async function piRuntime(): Promise<PiRuntime> {
  return (await load()).runtime;
}

/** pi's id of this installation, as `pi auth login` gives a provider that asks for one. */
export async function piDeviceId(cwd: string): Promise<string> {
  const { sdk } = await load();
  return sdk.SettingsManager.create(cwd, sdk.getAgentDir()).getOrCreateDeviceId();
}

/** Every provider id pi's runtime knows (built-in, models.json), with or without models; empty when it cannot start. */
export async function knownProviderIds(): Promise<string[]> {
  try {
    return (await piRuntime()).getProviders().map((provider) => provider.id);
  } catch {
    return [];
  }
}
