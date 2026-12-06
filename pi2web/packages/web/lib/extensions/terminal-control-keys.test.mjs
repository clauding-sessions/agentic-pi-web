import assert from "node:assert/strict";
import test from "node:test";
import { toTerminalKeyData } from "./terminal-input.ts";
import { importSystemPi, skipWithoutPi } from "../../test-support/system-pi.mjs";

const { parseKey } = (await importSystemPi("@earendil-works/pi-tui")) ?? {};

test("custom panels receive the control characters a terminal sends", { skip: skipWithoutPi }, () => {
  const ctrl = (key) => toTerminalKeyData({ key, ctrlKey: true, altKey: false, metaKey: false, shiftKey: false });
  assert.equal(ctrl(" "), "\x00");
  assert.equal(ctrl("/"), "\x1f");
  assert.equal(ctrl("-"), "\x1f");
  assert.equal(parseKey(ctrl(" ")), "ctrl+space");
});
