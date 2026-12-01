// Uploads of files and folders (from Pi Web's upload-route test). Error texts
// are short now (B8): no errno message, no server path.
import assert from "node:assert/strict";
import fs, { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileUrl, filesApp } from "./test-support.ts";

type T = Parameters<typeof filesApp>[0];

function fixture(t: T) {
  const app = filesApp(t);
  const directory = mkdtempSync(join(app.base, "files-"));
  app.roots.allow(directory);
  const destination = join(directory, "important.txt");
  writeFileSync(destination, "original contents");
  const upload = (strategy = "overwrite", names = ["important.txt"], contents: string | Buffer = "replacement", paths: string[] = []) => {
    const form = new FormData();
    for (const name of names) form.append("files", new File([contents], name));
    for (const uploadPath of paths) form.append("paths", uploadPath);
    return app.fetch(fileUrl(directory, "upload", `&conflict=${strategy}`), { method: "POST", body: form });
  };
  const check = (paths: unknown) => app.post(fileUrl(directory, "upload-check"), { paths });
  return { ...app, directory, destination, upload, check };
}

for (const partial of [false, true]) {
  test(`a failed overwrite keeps the original and cleans up (partial write: ${partial})`, async (t) => {
    const { directory, destination, upload } = fixture(t);
    const write = fs.promises.writeFile;
    let injected = false;
    t.mock.method(fs.promises, "writeFile", async (target: string, ...args: [Uint8Array, fs.WriteFileOptions]) => {
      if (String(target).startsWith(directory + "/")) {
        injected = true;
        if (partial) await write(target, "partial replacement", args[1]);
        throw Object.assign(new Error(`ENOSPC: no space left, write '${target}'`), { code: "ENOSPC" });
      }
      return write(target, ...args);
    });
    const response = await upload();
    assert.equal(injected, true);
    assert.equal(response.status, 207);
    assert.deepEqual(await response.json(), { uploaded: [], skipped: [], errors: [{ name: "important.txt", error: "Disk full" }] });
    assert.equal(readFileSync(destination, "utf8"), "original contents");
    assert.deepEqual(readdirSync(directory), ["important.txt"]);
  });
}

test("a failed replacement rename keeps the original and cleans up", async (t) => {
  const { directory, destination, upload } = fixture(t);
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (to === destination) {
      assert.equal(readFileSync(from, "utf8"), "replacement");
      assert.equal(readFileSync(to, "utf8"), "original contents");
      throw Object.assign(new Error("simulated EACCES"), { code: "EACCES" });
    }
    return rename(from, to);
  });
  const response = await upload();
  assert.equal(response.status, 207);
  assert.equal(((await response.json()) as { errors: { error: string }[] }).errors[0]?.error, "Permission denied");
  assert.equal(readFileSync(destination, "utf8"), "original contents");
  assert.deepEqual(readdirSync(directory), ["important.txt"]);
});

test("an overwrite and a fresh upload leave only complete files", async (t) => {
  const { directory, destination, upload } = fixture(t);
  const response = await upload("overwrite", ["important.txt", "new.txt"]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: ["important.txt", "new.txt"], skipped: [], errors: [] });
  assert.equal(readFileSync(destination, "utf8"), "replacement");
  assert.equal(readFileSync(join(directory, "new.txt"), "utf8"), "replacement");
  assert.deepEqual(readdirSync(directory).sort(), ["important.txt", "new.txt"]);
});

test("an overwrite keeps the file's mode", async (t) => {
  const { destination, upload } = fixture(t);
  fs.chmodSync(destination, 0o640);
  assert.equal((await upload()).status, 200);
  assert.equal(statSync(destination).mode & 0o777, 0o640);
});

test("refuses a destination changed to a link while the replacement is staged", async (t) => {
  const { directory, destination, base, upload } = fixture(t);
  const outside = mkdtempSync(join(base, "changed-outside-"));
  writeFileSync(join(outside, "secret.txt"), "private contents");
  const write = fs.promises.writeFile;
  t.mock.method(fs.promises, "writeFile", async (target: string, ...args: [Uint8Array, fs.WriteFileOptions]) => {
    const result = await write(target, ...args);
    if (String(target).startsWith(directory + "/")) {
      unlinkSync(destination);
      symlinkSync(outside, destination);
    }
    return result;
  });
  const response = await upload();
  assert.equal(response.status, 207);
  assert.equal(((await response.json()) as { errors: { error: string }[] }).errors[0]?.error, "Cannot replace a folder or link");
  assert.equal(lstatSync(destination).isSymbolicLink(), true);
  assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "private contents");
  assert.deepEqual(readdirSync(directory), ["important.txt"]);
});

test("one file may fill the 100MB limit, and one byte more is refused", async (t) => {
  const { directory, upload } = fixture(t);
  const limit = 100 * 1024 * 1024;
  const atLimit = await upload("error", ["full.bin"], Buffer.alloc(limit));
  assert.equal(atLimit.status, 200);
  assert.deepEqual(await atLimit.json(), { uploaded: ["full.bin"], skipped: [], errors: [] });
  assert.equal(statSync(join(directory, "full.bin")).size, limit);
  const over = await upload("error", ["over.bin"], Buffer.alloc(limit + 1));
  assert.equal(over.status, 413);
  assert.deepEqual(await over.json(), { error: "Uploads must total 100MB or less" });
  assert.deepEqual(readdirSync(directory).sort(), ["full.bin", "important.txt"]);
});

test("files that pass the limit only together are refused before any is written", async (t) => {
  const { directory, upload } = fixture(t);
  const response = await upload("error", ["first.bin", "second.bin"], Buffer.alloc(50 * 1024 * 1024 + 1));
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "Uploads must total 100MB or less" });
  assert.deepEqual(readdirSync(directory), ["important.txt"]);
});

test("a body past the request limit is refused while it is read", async (t) => {
  const { directory, fetch } = fixture(t);
  const res = await fetch(fileUrl(directory, "upload"), {
    method: "POST",
    headers: { "content-type": "multipart/form-data; boundary=x" },
    body: Buffer.alloc(117 * 1024 * 1024),
  });
  assert.equal(res.status, 413);
  assert.deepEqual(readdirSync(directory), ["important.txt"]);
});

test("error and skip keep the existing file", async (t) => {
  const { destination, upload } = fixture(t);
  const refused = await upload("error");
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "One or more files already exist", conflicts: ["important.txt"], nonReplaceable: [] });
  const response = await upload("skip");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: [], skipped: ["important.txt"], errors: [] });
  assert.equal(readFileSync(destination, "utf8"), "original contents");
  assert.equal((await upload("replace")).status, 400);
});

test("an overwrite refuses folders and folder links without touching their targets", async (t) => {
  const { directory, base, upload } = fixture(t);
  const outside = mkdtempSync(join(base, "outside-"));
  writeFileSync(join(outside, "secret.txt"), "private contents");
  mkdirSync(join(directory, "folder"));
  symlinkSync(outside, join(directory, "linked"));
  const response = await upload("overwrite", ["folder", "linked"]);
  assert.equal(response.status, 207);
  const body = (await response.json()) as { uploaded: string[]; errors: { name: string }[] };
  assert.deepEqual(body.uploaded, []);
  assert.deepEqual(body.errors.map((entry) => entry.name), ["folder", "linked"]);
  assert.equal(lstatSync(join(directory, "linked")).isSymbolicLink(), true);
  assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "private contents");
});

test("a folder upload writes each file at its path, creating the folders", async (t) => {
  const { directory, upload, check } = fixture(t);
  const paths = ["data/a.csv", "data/sub/b.csv"];
  const response = await upload("error", ["a.csv", "b.csv"], "rows", paths);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { uploaded: paths, skipped: [], errors: [] });
  assert.equal(readFileSync(join(directory, "data", "sub", "b.csv"), "utf8"), "rows");
  const checked = await check([...paths, "data/new.csv"]);
  assert.deepEqual(checked.data, { conflicts: paths, nonReplaceable: [] });
  const skipped = await upload("skip", ["a.csv", "new.csv"], "again", ["data/a.csv", "data/new.csv"]);
  assert.deepEqual(await skipped.json(), { uploaded: ["data/new.csv"], skipped: ["data/a.csv"], errors: [] });
  assert.equal(readFileSync(join(directory, "data", "a.csv"), "utf8"), "rows");
});

test("a folder upload refuses unsafe paths before writing anything", async (t) => {
  const { directory, base, upload, check } = fixture(t);
  for (const unsafe of ["../escape.txt", "/abs.txt", "data/../../escape.txt", ".git/hooks/pre-commit", "a//b"]) {
    assert.equal((await upload("error", ["ok.txt", "x.txt"], "x", ["ok.txt", unsafe])).status, 400, unsafe);
    assert.equal((await check([unsafe])).status, 400, unsafe);
  }
  assert.equal((await upload("error", ["a.txt", "b.txt"], "x", ["a.txt"])).status, 400);
  assert.equal((await check("a.txt")).status, 400);
  assert.equal((await check([])).status, 400);
  assert.deepEqual(readdirSync(directory), ["important.txt"]);
  assert.equal(fs.existsSync(join(base, "escape.txt")), false);
});

test("a folder upload never writes through a link or into a file on its way", async (t) => {
  const { directory, base, upload } = fixture(t);
  const outside = mkdtempSync(join(base, "upload-link-outside-"));
  symlinkSync(outside, join(directory, "linked"));
  const response = await upload("overwrite", ["x.txt", "y.txt", "z.txt"], "x", ["linked/x.txt", "important.txt/y.txt", "fine/z.txt"]);
  assert.equal(response.status, 207);
  const body = (await response.json()) as { uploaded: string[]; errors: unknown[] };
  assert.deepEqual(body.uploaded, ["fine/z.txt"]);
  assert.deepEqual(body.errors, [
    { name: "linked/x.txt", error: "linked is not a folder" },
    { name: "important.txt/y.txt", error: "important.txt is not a folder" },
  ]);
  assert.deepEqual(readdirSync(outside), []);
});

test("a name taken after the check fails as already existing, without the server's path", async (t) => {
  const { directory, upload } = fixture(t);
  const write = fs.promises.writeFile;
  t.mock.method(fs.promises, "writeFile", async (target: string, ...args: [Uint8Array, fs.WriteFileOptions]) => {
    if (String(target) === join(directory, "data", "late.txt")) writeFileSync(target, "theirs");
    return write(target, ...args);
  });
  const response = await upload("error", ["late.txt"], "mine", ["data/late.txt"]);
  assert.equal(response.status, 207);
  const body = await response.json();
  assert.deepEqual((body as { errors: unknown }).errors, [{ name: "data/late.txt", error: "Already exists" }]);
  assert.doesNotMatch(JSON.stringify(body), new RegExp(directory.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(readFileSync(join(directory, "data", "late.txt"), "utf8"), "theirs");
});

test("uploads only into an allowed folder, never into .git", async (t) => {
  const { base, directory, upload, fetch } = fixture(t);
  const outside = mkdtempSync(join(base, "outside-"));
  const form = new FormData();
  form.append("files", new File(["x"], "x.txt"));
  assert.equal((await fetch(fileUrl(outside, "upload"), { method: "POST", body: form })).status, 403);
  mkdirSync(join(directory, ".git"));
  assert.equal((await fetch(fileUrl(join(directory, ".git"), "upload"), { method: "POST", body: form })).status, 403);
  assert.deepEqual(readdirSync(outside), []);
  assert.equal((await upload("error", ["n.txt"])).status, 200);
});
