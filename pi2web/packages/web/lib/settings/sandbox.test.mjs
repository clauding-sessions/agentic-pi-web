import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { cleanedSandboxSettings, folderWarning, withProjectSandbox } = await jiti.import("./sandbox.ts");
const { projectSandbox: fromProjects } = await jiti.import("@pi2web/shared/sandbox-project");
const projectSandbox = (settings, cwd) => fromProjects(settings?.projects, cwd);

const settings = {
  version: 1,
  folders: [],
  projects: [
    { path: "/work", enabled: true, network: true },
    { path: "/work/app", enabled: true, network: false },
    { path: "/work/app-old", enabled: false, network: true },
  ],
};

test("a new session starts from the innermost project holding it, else off", () => {
  assert.deepEqual(projectSandbox(settings, "/work/app/sub"), { enabled: true, network: false });
  assert.deepEqual(projectSandbox(settings, "/work/application"), { enabled: true, network: true }, "a name that only starts alike is not inside");
  assert.deepEqual(projectSandbox(settings, "/work/app-old"), { enabled: false, network: true });
  assert.deepEqual(projectSandbox(settings, "/elsewhere"), { enabled: false, network: true });
  assert.deepEqual(projectSandbox(null, "/work"), { enabled: false, network: true });
});

test("saving a project's choice keeps one entry per project", () => {
  const next = withProjectSandbox(settings, "/work/app/", { enabled: false, network: true });
  assert.equal(next.projects.filter((project) => project.path === "/work/app").length, 1);
  assert.deepEqual(next.projects.at(-1), { path: "/work/app", enabled: false, network: true });
});

test("folders that weaken the sandbox are named", () => {
  const home = "/home/u";
  assert.equal(folderWarning({ path: "/home/u", access: "read" }, home), "home");
  assert.equal(folderWarning({ path: "/home", access: "read" }, home), "home");
  assert.equal(folderWarning({ path: "/home/u", access: "write" }, home), "startFiles");
  assert.equal(folderWarning({ path: "/home/u/.config/app", access: "write" }, home), "startFiles");
  assert.equal(folderWarning({ path: "/run", access: "read" }, home), "sockets");
  assert.equal(folderWarning({ path: "/var/run/docker.sock", access: "read" }, home), "sockets");
  assert.equal(folderWarning({ path: "/", access: "read" }, home), "sockets", "/ holds /run");
  assert.equal(folderWarning({ path: "/usr/local", access: "write" }, home), "system");
  assert.equal(folderWarning({ path: "/usr/local", access: "read" }, home), undefined);
  assert.equal(folderWarning({ path: "/home/u/data", access: "write" }, home), undefined);
  assert.equal(folderWarning({ path: "/data/shared/", access: "write" }, home), undefined);
  assert.equal(folderWarning({ path: "relative", access: "write" }, home), undefined);
});

test("the server gets trimmed paths and no empty project", () => {
  assert.deepEqual(
    cleanedSandboxSettings({ version: 1, folders: [{ path: " /data/ ", access: "read", project: " " }, { path: "/x", access: "write", project: "/w/" }], projects: [{ path: "/w/", enabled: true, network: false }] }),
    { version: 1, folders: [{ path: "/data", access: "read" }, { path: "/x", access: "write", project: "/w" }], projects: [{ path: "/w", enabled: true, network: false }] },
  );
});
