// From Pi Web's lib/directory-browser.test.mjs (POSIX only now).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

async function loadSubject() {
  return import("./browse.ts");
}

test("lists directories and directory symlinks without returning files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "p2w-browse-"));
  try {
    await mkdir(path.join(root, "project"));
    await writeFile(path.join(root, "notes.txt"), "test", "utf8");
    await symlink(path.join(root, "project"), path.join(root, "linked-project"));

    const { listDirectories } = await loadSubject();
    const directories = await listDirectories(root);

    assert.deepEqual(directories.map((entry) => entry.name), ["linked-project", "project"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("expands home-relative paths, finds the parent, and rejects missing directories", async () => {
  const { normalizeDirectory, parentDirectory, resolveDirectory } = await loadSubject();
  assert.equal(normalizeDirectory("~/project"), path.join(homedir(), "project"));
  assert.equal(normalizeDirectory("~", "/home/u"), "/home/u");
  assert.equal(parentDirectory("/a/b"), "/a");
  assert.equal(parentDirectory("/"), null);
  await assert.rejects(resolveDirectory(path.join(tmpdir(), `p2w-missing-${Date.now()}`)));
});

test("creates one direct child directory and returns its resolved path", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "p2w-create-directory-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { createChildDirectory, resolveDirectory } = await loadSubject();
  const createdPath = await createChildDirectory(root, "new-project");

  assert.equal(createdPath, await resolveDirectory(path.join(root, "new-project")));
  await assert.rejects(createChildDirectory(root, "new-project"), { code: "EEXIST" });
});

test("new directory names cannot escape the current directory", async () => {
  const { isValidDirectoryName } = await loadSubject();

  assert.equal(isValidDirectoryName("project"), true);
  assert.equal(isValidDirectoryName("project name"), true);
  assert.equal(isValidDirectoryName(""), false);
  assert.equal(isValidDirectoryName("."), false);
  assert.equal(isValidDirectoryName(".."), false);
  assert.equal(isValidDirectoryName("../outside"), false);
  assert.equal(isValidDirectoryName("nested/directory"), false);
  assert.equal(isValidDirectoryName("nested\\directory"), false);
  assert.equal(isValidDirectoryName("bad\0name"), false);
});
