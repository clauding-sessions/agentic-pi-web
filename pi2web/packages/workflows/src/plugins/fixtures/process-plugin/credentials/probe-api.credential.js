/* global process -- the probe reports which process it runs in */
// A credential for the plugin process's tests: authenticate() and test() run in the plugin process.
export default {
  apiVersion: 1,
  name: "probeApi",
  displayName: "Probe API",
  properties: [{ name: "token", displayName: "Token", type: "string", default: "", typeOptions: { password: true } }],
  authenticate: (data, request) => ({ ...request, headers: { ...request.headers, "x-probe": `${data.token}@${process.pid}` } }),
  test: async (data) => ({ ok: data.token === "good", message: `checked in ${process.pid}` }),
};
