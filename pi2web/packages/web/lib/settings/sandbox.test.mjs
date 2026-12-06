import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { cleanedSandboxSettings, folderWarning, freedPlaces, placesIn, withProjectSandbox } = await jiti.import("./sandbox.ts");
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
  assert.equal(folderWarning({ path: "/home/u", access: "write" }, home), "home", "its start files stay read-only");
  assert.equal(folderWarning({ path: "/home/u", access: "write" }, home, [{ path: "/home/u/.bashrc", kind: "readOnly" }]), "startFiles");
  assert.equal(folderWarning({ path: "/home/u", access: "read" }, home, [{ path: "/home/u/.bashrc", kind: "readOnly" }]), "home", "read-only anyway");
  assert.equal(folderWarning({ path: "/home/u/.config/app", access: "write" }, home), undefined);
  assert.equal(folderWarning({ path: "/run", access: "read" }, home), "sockets");
  assert.equal(folderWarning({ path: "/var/run/docker.sock", access: "read" }, home), "sockets");
  assert.equal(folderWarning({ path: "/home/u", access: "read" }, home, [{ path: "/home/u/.docker", kind: "socket" }]), "sockets");
  assert.equal(folderWarning({ path: "/usr/local", access: "write" }, home), "system");
  assert.equal(folderWarning({ path: "/usr/local", access: "read" }, home), undefined);
  assert.equal(folderWarning({ path: "/home/u/data", access: "write" }, home), undefined);
  assert.equal(folderWarning({ path: "/data/shared/", access: "write" }, home), undefined);
  assert.equal(folderWarning({ path: "relative", access: "write" }, home), undefined);
});

test("the sensitive places a folder holds, and the ones the settings free by path or pattern", () => {
  const sensitive = [
    { path: "/home/u/.bashrc", kind: "readOnly" },
    { path: "/home/u/.config/git", kind: "readOnly" },
    { path: "/home/u/.docker", kind: "socket" },
  ];
  assert.deepEqual(placesIn({ path: "/home/u/", access: "write" }, sensitive), sensitive);
  assert.deepEqual(placesIn({ path: "/home/u", access: "read" }, sensitive), [sensitive[2]]);
  assert.deepEqual(placesIn({ path: "/home/*", access: "write" }, sensitive), [], "a pattern's places are known on the server only");
  assert.deepEqual(freedPlaces({ writableSensitive: ["/home/u/.config/*", "/home/u/.bashrc/"] }, sensitive), sensitive.slice(0, 2));
});

test("the server gets trimmed paths and no empty project", () => {
  assert.deepEqual(
    cleanedSandboxSettings({ version: 1, folders: [{ path: " /data/ ", access: "read", project: " " }, { path: "/x", access: "write", project: "/w/" }], projects: [{ path: "/w/", enabled: true, network: false }] }),
    { version: 1, folders: [{ path: "/data", access: "read" }, { path: "/x", access: "write", project: "/w" }], projects: [{ path: "/w", enabled: true, network: false }] },
  );
  assert.deepEqual(cleanedSandboxSettings({ version: 1, folders: [], projects: [], writableSensitive: [" /a/ ", "/a", ""] }).writableSensitive, ["/a"]);
  assert.equal("writableSensitive" in cleanedSandboxSettings({ version: 1, folders: [], projects: [], writableSensitive: [] }), false);
});
