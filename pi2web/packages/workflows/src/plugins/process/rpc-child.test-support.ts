// A plugin-process stand-in for rpc-endpoint.test.ts: methods that answer,
// call back synchronously, loop forever or crash.
import { RpcEndpoint } from "./rpc-endpoint.ts";

const rpc = new RpcEndpoint("plugin");
rpc.onClose(() => process.exit(0));
rpc.handle("echo", async (params) => params);
rpc.handleSync("add", (params) => (params as number[]).reduce((sum, n) => sum + n, 0));
// Asks the server synchronously while the server may itself wait on us.
rpc.handleSync("askBack", (params) => rpc.requestSync("double", params, 5_000));
rpc.handle("askBackAsync", async (params) => rpc.requestSync("double", params, 5_000));
rpc.handleSync("loop", () => { for (;;) { /* stuck */ } });
rpc.handle("crash", async () => process.exit(3));
rpc.handle("wait", (_params, meta) => new Promise((resolve) => meta.signal.addEventListener("abort", () => resolve("cancelled"))));
rpc.handle("buffer", async (params) => Buffer.concat([params as Buffer, Buffer.from("!")]));
rpc.handle("fail", async () => { const error = new Error("nope"); error.name = "TypeError"; throw error; });
