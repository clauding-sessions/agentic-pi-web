import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { isBashOutputReferenced, readUtf8FileWithinLimit, resolveBashOutputPath } from "./bash-output.ts";

test("accepts only pi bash logs directly inside the temp directory", () => {
  const tempRoot = join(tmpdir(), "p2w-output-tests");
  assert.equal(resolveBashOutputPath(join(tempRoot, "pi-bash-ab12.log"), tempRoot), resolve(tempRoot, "pi-bash-ab12.log"));
  assert.equal(resolveBashOutputPath(join(tempRoot, "..", "pi-bash-ab12.log"), tempRoot), null);
  assert.equal(resolveBashOutputPath(join(tempRoot, "pi-bash-ab12.log.bak"), tempRoot), null);
  assert.equal(resolveBashOutputPath(join(`${tempRoot}-other`, "pi-bash-ab12.log"), tempRoot), null);
});

test("reads small output and refuses oversized output before buffering it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "p2w-bash-output-"));
  const filePath = join(dir, "pi-bash-ab12.log");
  try {
    await writeFile(filePath, "shell output", "utf8");
    assert.deepEqual(await readUtf8FileWithinLimit(filePath, 32), { tooLarge: false, content: "shell output", size: 12 });
    assert.deepEqual(await readUtf8FileWithinLimit(filePath, 4), { tooLarge: true, size: 12 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("refuses a symbolic link", async () => {
  const dir = await mkdtemp(join(tmpdir(), "p2w-bash-output-link-"));
  try {
    await writeFile(join(dir, "target.log"), "not through a link", "utf8");
    await symlink(join(dir, "target.log"), join(dir, "pi-bash-link.log"));
    await assert.rejects(() => readUtf8FileWithinLimit(join(dir, "pi-bash-link.log")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("only a `!` command's own output path counts as the session's", () => {
  const entries = [
    { type: "message", id: "a", message: { role: "bashExecution", fullOutputPath: "/tmp/pi-bash-1.log" } },
    { type: "message", id: "b", message: { role: "user", content: "/tmp/pi-bash-2.log" } },
  ];
  assert.equal(isBashOutputReferenced(entries, "/tmp/pi-bash-1.log"), true);
  assert.equal(isBashOutputReferenced(entries, "/tmp/pi-bash-2.log"), false);
});
