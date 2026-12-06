import assert from "node:assert/strict";
import { test } from "node:test";
import { SETTINGS_PROXY_ENV, environmentProxy, parseHttpProxy, proxyLaunchEnv } from "./http-proxy.ts";

test("parseHttpProxy: pi's accepted URLs", () => {
  assert.equal(parseHttpProxy(" http://u:p@proxy:3128 "), "http://u:p@proxy:3128");
  assert.equal(parseHttpProxy("http://proxy:3128/path"), undefined);
  assert.equal(parseHttpProxy("socks5://proxy:1080"), "socks5://proxy:1080");
  assert.equal(parseHttpProxy("ftp://proxy"), undefined);
  assert.equal(parseHttpProxy(3128), undefined);
});

test("proxyLaunchEnv: the setting's http proxy for Pi2Web and its children, loopback direct", () => {
  const env = proxyLaunchEnv({ PATH: "/bin", NO_PROXY: "corp.local" }, "http://proxy:3128");
  assert.deepEqual(env, {
    PATH: "/bin",
    NODE_USE_ENV_PROXY: "1",
    [SETTINGS_PROXY_ENV]: "http://proxy:3128",
    HTTP_PROXY: "http://proxy:3128",
    HTTPS_PROXY: "http://proxy:3128",
    NO_PROXY: "corp.local,localhost,127.0.0.1,::1",
  });
  // Started that way: no second start.
  assert.equal(proxyLaunchEnv(env ?? {}, "http://proxy:3128"), undefined);
});

test("proxyLaunchEnv: the environment's own variables win; no proxy, a socks proxy or a running proxy start nothing", () => {
  const env = proxyLaunchEnv({ https_proxy: "http://own:8080" }, "http://proxy:3128");
  assert.equal(env?.https_proxy, "http://own:8080");
  assert.equal(env?.HTTPS_PROXY, undefined);
  assert.equal(env?.HTTP_PROXY, "http://proxy:3128");
  assert.equal(proxyLaunchEnv({}, undefined), undefined);
  assert.equal(proxyLaunchEnv({}, "socks5://proxy:1080"), undefined);
  assert.equal(proxyLaunchEnv({ NODE_USE_ENV_PROXY: "1", HTTP_PROXY: "http://own:8080" }, undefined), undefined);
  // An own variable alone still needs Node's proxy support.
  assert.equal(proxyLaunchEnv({ HTTP_PROXY: "http://own:8080" }, undefined)?.NODE_USE_ENV_PROXY, "1");
});

test("environmentProxy: a value Pi2Web set from the setting is not the environment's own", () => {
  assert.equal(environmentProxy({ HTTP_PROXY: "http://p:1", [SETTINGS_PROXY_ENV]: "http://p:1" }, "http_proxy"), undefined);
  assert.deepEqual(environmentProxy({ http_proxy: "http://own:1" }, "http_proxy"), { url: "http://own:1", label: "http_proxy" });
});
