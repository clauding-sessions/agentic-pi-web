import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { shellQuote, spawnPiInTerminal, terminalCommand } from "./pi-terminal.ts";

test("words reach the command unchanged through /bin/sh", () => {
  const words = ["plain", "it's", "$HOME", "`id`", "a b", "; rm -rf /", "\"q\"", "'", ""];
  const result = spawnSync("/bin/sh", ["-c", `printf '%s\\n' ${words.map(shellQuote).join(" ")}`], { encoding: "utf8" });
  assert.deepEqual(result.stdout.split("\n").slice(0, -1), words);
});

test("script runs pi with a shell only on Linux, never echoing input", () => {
  assert.deepEqual(terminalCommand("darwin", "/opt/pi", ["auth", "login", "x"]), { args: ["-q", "/dev/null", "/opt/pi", "auth", "login", "x"], env: {} });
  assert.deepEqual(terminalCommand("linux", "/opt/my pi", ["auth", "login", "x"]), {
    args: ["-q", "-e", "-E", "never", "-c", "'/opt/my pi' 'auth' 'login' 'x'", "/dev/null"],
    env: { SHELL: "/bin/sh" },
  });
});

test("the command gets a terminal on stdin and stdout, and reads what is written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-tty-"));
  try {
    const fake = join(dir, "fake pi");
    writeFileSync(fake, '#!/bin/sh\n[ -t 0 ] && [ -t 1 ] && echo "tty $1"\nprintf "Name: "\nread name\necho "got $name"\n');
    chmodSync(fake, 0o700);
    const child = spawnPiInTerminal(fake, { PATH: process.env.PATH }, ["it's"], dir);
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.includes("Name: ") && !output.includes("got")) child.stdin?.write("Ada\r");
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(code, 0);
    assert.match(output, /tty it's/);
    assert.match(output, /got Ada/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
