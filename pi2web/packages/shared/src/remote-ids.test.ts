// The remote namespaces (T12.4): ids and folders of a remote PC parse back to
// the device and its own names, and nothing else parses as one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isRemotePath, isRemoteSessionId, parseRemotePath, parseRemoteSessionId, remotePath, remoteProjectRoot, remoteSessionId } from "./remote-ids.ts";

const device = "d-abcdefghij_-";

test("a remote session id names the device and the runner's id, within the local id length", () => {
  const id = remoteSessionId(device, "2f0c-11.a");
  assert.equal(id, `remote.${device}.2f0c-11.a`);
  assert.deepEqual(parseRemoteSessionId(id as string), { deviceId: device, sessionId: "2f0c-11.a" });
  assert.ok(isRemoteSessionId(id as string));
  assert.equal(remoteSessionId("d-short", "x"), undefined);
  assert.equal(remoteSessionId(device, "a/b"), undefined);
  assert.equal(remoteSessionId(device, "x".repeat(120)), undefined);
  for (const local of ["2f0c", "remote.", `remote.${device}`, `remote.${device}.`, "remote.d-bad.x", `remote.${device}.a b`]) {
    assert.equal(parseRemoteSessionId(local), undefined, local);
  }
});

test("a remote folder names the device and an absolute path there; dot segments and NUL are refused", () => {
  assert.equal(remotePath(device, "/"), `/@remote/${device}`);
  assert.equal(remotePath(device, "/home/u/p"), `/@remote/${device}/home/u/p`);
  assert.deepEqual(parseRemotePath(`/@remote/${device}`), { deviceId: device, path: "/" });
  assert.deepEqual(parseRemotePath(`/@remote/${device}//home//u/`), { deviceId: device, path: "/home/u" });
  assert.ok(isRemotePath("/@remote") && isRemotePath(`/@remote/${device}/x`));
  assert.ok(!isRemotePath("/@remotex") && !isRemotePath("/home/@remote/x"));
  for (const bad of [`/@remote/${device}/a/../b`, `/@remote/${device}/./a`, `/@remote/${device}/a\0`, "/@remote/d-x/a", "/home/u"]) {
    assert.equal(parseRemotePath(bad), undefined, bad);
  }
});

test("a remote worktree where Pi2Web makes them groups under its repository; any other folder is its own project", () => {
  const pc = "/@remote/d-abcdefghijkl";
  assert.equal(remoteProjectRoot(`${pc}/work/repo-worktrees/feature`), `${pc}/work/repo`);
  assert.equal(remoteProjectRoot(`${pc}/work/repo`), `${pc}/work/repo`);
  assert.equal(remoteProjectRoot(`${pc}/work/repo-worktrees`), `${pc}/work/repo-worktrees`);
  assert.equal(remoteProjectRoot(`${pc}/work/repo-worktrees/feature/src`), `${pc}/work/repo-worktrees/feature/src`);
  assert.equal(remoteProjectRoot(`${pc}/-worktrees/feature`), `${pc}/-worktrees/feature`);
  assert.equal(remoteProjectRoot(`${pc}/work/-worktrees/feature`), `${pc}/work/-worktrees/feature`);
});
