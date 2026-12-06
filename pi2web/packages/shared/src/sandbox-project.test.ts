import assert from "node:assert/strict";
import { test } from "node:test";
import { SANDBOX_CHOICE_OFF, projectSandbox, withinFolder } from "./sandbox-project.ts";

test("withinFolder: the folder itself and what lies inside it, not a sibling with the same prefix", () => {
  assert.equal(withinFolder("/home/a", "/home/a"), true);
  assert.equal(withinFolder("/home/a/b", "/home/a/"), true);
  assert.equal(withinFolder("/home/ab", "/home/a"), false);
  assert.equal(withinFolder("/x", "/"), true);
});

test("projectSandbox: the innermost listed project decides, else off", () => {
  const projects = [
    { path: "/p", enabled: true, network: true },
    { path: "/p/inner", enabled: false, network: true },
    { path: "/q", enabled: true, network: false },
  ];
  assert.deepEqual(projectSandbox(projects, "/p/x"), { enabled: true, network: true });
  assert.deepEqual(projectSandbox(projects, "/p/inner/y"), { enabled: false, network: true });
  assert.deepEqual(projectSandbox(projects, "/q"), { enabled: true, network: false });
  assert.deepEqual(projectSandbox(projects, "/elsewhere"), SANDBOX_CHOICE_OFF);
  assert.deepEqual(projectSandbox(undefined, "/p"), SANDBOX_CHOICE_OFF);
  assert.deepEqual(projectSandbox(projects, null), SANDBOX_CHOICE_OFF);
});
