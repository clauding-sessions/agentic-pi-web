// From Pi Web's lib/open-in-file-manager.test.mjs (Linux and macOS, and WSL's Explorer).
import assert from "node:assert/strict";
import test from "node:test";
import { fileManagerCommand, fileManagerPlatform, isFileManagerSupported, isLoopbackHost, launchFileManager, windowsPathForWsl } from "./file-manager.ts";

test("opens a folder with each platform's file manager", () => {
  assert.deepEqual(fileManagerCommand("darwin", "/Users/dev/repo", false), { command: "open", args: ["/Users/dev/repo"] });
  assert.deepEqual(fileManagerCommand("linux", "/home/dev/repo", false), { command: "xdg-open", args: ["/home/dev/repo"] });
  assert.deepEqual(fileManagerCommand("win32", "C:\\work", false), { command: "explorer.exe", args: ["C:\\work"] });
  assert.equal(fileManagerCommand("aix", "/tmp", false), null);
});

test("reveals an entry selected in its folder, never opening it", () => {
  assert.deepEqual(fileManagerCommand("darwin", "/Users/dev/repo/Tool.app", true), { command: "open", args: ["-R", "/Users/dev/repo/Tool.app"] });
  assert.deepEqual(fileManagerCommand("win32", "D:\\work\\my repo\\a.txt", true), { command: "explorer.exe", args: ["/select,", "D:\\work\\my repo\\a.txt"] });
  // xdg-open has no selection: the folder that holds it.
  assert.deepEqual(fileManagerCommand("linux", "/home/dev/repo/src/a.ts", true), { command: "xdg-open", args: ["/home/dev/repo/src"] });
});

test("reports platforms without a file manager", () => {
  assert.equal(isFileManagerSupported("darwin"), true);
  assert.equal(isFileManagerSupported("linux"), true);
  assert.equal(isFileManagerSupported("win32"), false);
  assert.equal(isFileManagerSupported("hasOwnProperty"), false);
});

test("treats loopback host headers as local, everything else as remote", () => {
  for (const host of ["localhost:30141", "LOCALHOST", "127.0.0.1:30141", "127.8.9.10", "[::1]:30141", "pi.localhost"]) assert.equal(isLoopbackHost(host), true, host);
  for (const host of ["192.168.1.20:30141", "example.com", "[2001:db8::1]:30141", "", undefined, "127.0.0.1.example.com"]) assert.equal(isLoopbackHost(host), false, String(host));
});

test("refuses to launch on platforms without a file manager", async () => {
  await assert.rejects(launchFileManager("/tmp", false, {}, "aix"), /Unsupported platform/);
});

test("hands a WSL path to Windows' Explorer in its Windows form", () => {
  assert.equal(fileManagerPlatform("linux", { WSL_DISTRO_NAME: "Ubuntu" }), "win32");
  assert.equal(fileManagerPlatform("linux", {}), "linux");
  assert.equal(windowsPathForWsl("/mnt/c/dev/repo", "Ubuntu"), "C:\\dev\\repo");
  assert.equal(windowsPathForWsl("/mnt/d", "Ubuntu"), "D:\\");
  assert.equal(windowsPathForWsl("/home/me/repo/", "Ubuntu"), "\\\\wsl$\\Ubuntu\\home\\me\\repo");
  assert.equal(windowsPathForWsl("/", "Ubuntu"), "\\\\wsl$\\Ubuntu\\");
});
