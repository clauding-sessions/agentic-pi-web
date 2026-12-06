import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, parseVersion } from "./pi-version.ts";

test("parses and compares versions", () => {
  assert.equal(parseVersion("1.8.0\n"), "1.8.0");
  assert.equal(parseVersion("pi v2.10.3-beta.1"), "2.10.3");
  assert.equal(parseVersion("no version"), undefined);
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
  assert.equal(compareVersions("1.8.0", "1.8.0"), 0);
  assert.equal(compareVersions("0.99.0", "1.0.0"), -1);
});
