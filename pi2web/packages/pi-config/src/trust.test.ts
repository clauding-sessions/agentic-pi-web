// Project trust in pi's own file. The cross-checks load pi's trust store
// from the system pi (skipped without one): what Pi2Web writes, pi reads,
// and the other way round, under the same lock.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { ProjectTrust, TrustStoreError, requiresProjectTrust } from "./index.ts";

type T = { after(fn: () => void): void };
function temp(t: T): { home: string; agentDir: string; project: string } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-trust-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = join(home, "work", "project");
  mkdirSync(project, { recursive: true });
  return { home, agentDir: join(home, ".pi", "agent"), project };
}

/** pi's trust store from the system pi, or undefined. */
async function piTrustStore(): Promise<(new (agentDir: string) => { get(cwd: string): boolean | null; set(cwd: string, d: boolean): void }) | undefined> {
  const which = spawnSync("sh", ["-c", "command -v pi"]).stdout?.toString().trim();
  if (!which) return undefined;
  // The package holding pi's CLI, then its trust store (pi 1.7: dist/core/trust-manager.js).
  for (let dir = dirname(realpathSync(which)); dirname(dir) !== dir; dir = dirname(dir)) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string };
      if (pkg.name !== "@earendil-works/pi-coding-agent") continue;
      const module = (await import(pathToFileURL(join(dir, "dist", "core", "trust-manager.js")).href)) as { ProjectTrustStore: never };
      return module.ProjectTrustStore;
    } catch {
      continue;
    }
  }
  return undefined;
}

test("which folders need trust: .pi resources, a project .agents/skills, not a bare .pi or the user's own skills", (t) => {
  const { home, project } = temp(t);
  assert.equal(requiresProjectTrust(project, home), false);
  mkdirSync(join(project, ".pi"));
  assert.equal(requiresProjectTrust(project, home), false, "a bare .pi");
  mkdirSync(join(home, ".agents", "skills"), { recursive: true });
  assert.equal(requiresProjectTrust(project, home), false, "the user's own skills");
  writeFileSync(join(project, ".pi", "settings.json"), "{}");
  assert.equal(requiresProjectTrust(project, home), true);
  rmSync(join(project, ".pi", "settings.json"));
  mkdirSync(join(home, "work", ".agents", "skills"), { recursive: true });
  assert.equal(requiresProjectTrust(project, home), true, "a project's skills above the folder");
});

test("status and set: the nearest decision, inherited from a parent, written in pi's format", async (t) => {
  const { home, agentDir, project } = temp(t);
  const trust = new ProjectTrust(agentDir, home);
  assert.deepEqual(await trust.status(project), { requiresTrust: false, trusted: true, decision: null, inherited: false });
  mkdirSync(join(project, ".pi"));
  writeFileSync(join(project, ".pi", "mcp.json"), "{}");
  assert.deepEqual(await trust.status(project), { requiresTrust: true, trusted: false, decision: null, inherited: false });
  await trust.set(join(home, "work"), false);
  assert.deepEqual(await trust.status(project), { requiresTrust: true, trusted: false, decision: false, decisionPath: join(home, "work"), inherited: true });
  await trust.set(project, true);
  assert.deepEqual(await trust.status(project), { requiresTrust: true, trusted: true, decision: true, decisionPath: project, inherited: false });
  assert.equal(readFileSync(join(agentDir, "trust.json"), "utf8"), `${JSON.stringify({ [join(home, "work")]: false, [project]: true }, null, 2)}\n`);
});

test("a broken trust.json fails a folder that needs trust, never one that does not", async (t) => {
  const { home, agentDir, project } = temp(t);
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "trust.json"), "{ nope");
  const trust = new ProjectTrust(agentDir, home);
  const fresh = await trust.status(project);
  assert.equal(fresh.trusted, true);
  assert.match(fresh.decisionError ?? "", /not valid JSON/);
  mkdirSync(join(project, ".pi", "extensions"), { recursive: true });
  await assert.rejects(trust.status(project), TrustStoreError);
  await assert.rejects(trust.set(project, true), TrustStoreError);
  assert.equal(readFileSync(join(agentDir, "trust.json"), "utf8"), "{ nope", "left as it was");
});

test("a lock pi holds is waited for; a stale one is taken over", async (t) => {
  const { home, agentDir, project } = temp(t);
  mkdirSync(join(agentDir, "trust.json.lock"), { recursive: true });
  const trust = new ProjectTrust(agentDir, home);
  await assert.rejects(trust.set(project, true), /locked by another process/);
  const old = new Date(Date.now() - 60_000);
  (await import("node:fs")).utimesSync(join(agentDir, "trust.json.lock"), old, old);
  await trust.set(project, true);
  assert.equal((await trust.status(project)).decision, true);
});

test("pi reads what Pi2Web writes, and the other way round", async (t) => {
  const Store = await piTrustStore();
  if (!Store) return t.skip("pi not installed");
  const { home, agentDir, project } = temp(t);
  const other = join(home, "other");
  mkdirSync(other);
  await new ProjectTrust(agentDir, home).set(project, true);
  const pi = new Store(agentDir);
  assert.equal(pi.get(project), true);
  assert.equal(pi.get(join(project, "sub")), true, "inherited, as pi resolves it");
  pi.set(other, false);
  assert.equal((await new ProjectTrust(agentDir, home).status(other)).decision, false);
  assert.equal((await new ProjectTrust(agentDir, home).status(project)).decision, true, "pi kept Pi2Web's entry");
});
