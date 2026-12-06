import assert from "node:assert/strict";
import { test } from "node:test";
import { SETTINGS_PROXY_ENV } from "@pi2web/pi-config";
import { proxyView } from "./http-proxy-view.ts";

test("proxyView: the address without credentials, its source, and a restart when the setting changed", () => {
  assert.deepEqual(proxyView("http://u:p@proxy:3128", {}), { enabled: true, displayAddress: "http://proxy:3128", sources: { http: "settings", https: "settings" }, restartPending: true });
  // Started with the setting: the variables Pi2Web set count as the setting's.
  const started = { [SETTINGS_PROXY_ENV]: "http://proxy:3128", HTTP_PROXY: "http://proxy:3128", HTTPS_PROXY: "http://proxy:3128" };
  assert.equal(proxyView("http://proxy:3128", started).restartPending, false);
  assert.deepEqual(proxyView("http://proxy:3128", started).sources, { http: "settings", https: "settings" });
  // Turned off after the start: direct, once restarted.
  assert.deepEqual([proxyView(undefined, started).sources.http, proxyView(undefined, started).restartPending], ["direct", true]);
  // The environment's own proxy wins; the setting needs no restart then.
  assert.deepEqual(proxyView("http://proxy:3128", { HTTP_PROXY: "http://own:1", HTTPS_PROXY: "http://own:1" }).restartPending, false);
  // A socks proxy is pi's own: nothing to restart.
  assert.equal(proxyView("socks5://proxy:1080", {}).restartPending, false);
  assert.equal(proxyView(undefined, {}).restartPending, false);
});
