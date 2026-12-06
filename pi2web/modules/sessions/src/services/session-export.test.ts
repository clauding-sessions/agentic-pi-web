// A remote PC's session is exported here from the file its PC sends (T12.4/6):
// written into the export's private folder, rendered by pi there, gone after.
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { fakeExportHtml } from "@pi2web/server/testing";
import type { ServerContext } from "@pi2web/server";
import { SessionExportService } from "./session-export.ts";

const ID = "remote.d-abcdefghijkl.11111111-1111-4111-8111-111111111111";
const FILE = '{"type":"session","version":3,"id":"11111111-1111-4111-8111-111111111111","cwd":"/home/pc/app"}\n{"type":"message","id":"a","parentId":null,"message":{"role":"user","content":"hi"}}\n';

function service(sent: string | undefined, seen: string[]) {
  const ctx = {
    remote: { ownsSession: (id: string) => id.startsWith("remote."), readSessionFile: async () => sent },
    processes: {
      get: () => undefined,
      exportHtml: async (file: string, output: string, options: { cwd: string }) => {
        seen.push(file);
        assert.equal(dirname(file), options.cwd, "the file is in the private folder pi runs in");
        assert.equal(statSync(file).mode & 0o777, 0o600);
        await fakeExportHtml(file, output);
      },
    },
    log: { info() {}, warn() {}, error() {} },
  };
  return new SessionExportService(ctx as unknown as ServerContext);
}

test("a remote session is exported from the file its PC sends", async () => {
  const seen: string[] = [];
  const exported = await service(FILE, seen).export(ID);
  assert.equal(exported.name, "pi-session-11111111-1111-4111-8111-111111111111.html");
  const html = await new Response(exported.body).text();
  assert.match(html, /<p>2 lines<\/p>/);
  assert.equal(existsSync(dirname(seen[0] ?? "")), false, "nothing is left behind");

  await assert.rejects(service(undefined, []).export(ID), /did not send it/);
});
