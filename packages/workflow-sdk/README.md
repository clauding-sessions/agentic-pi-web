# @agentic-pi-web/workflow-sdk

Types, helpers and a test harness for Pi Web workflow plugins, interface **apiVersion 1**
(docs/specs/workflows/11-plugins.md). A plugin is a Pi package whose `package.json` has a
`pi.workflow` manifest:

```json
{ "pi": { "workflow": { "apiVersion": 1, "namespace": "hello", "nodes": ["./nodes/greet.node.js"], "credentials": ["./credentials/hello-api.credential.js"] } } }
```

- Node modules `export default` a `NodeType` (use `defineNode()` for types); credential modules a
  `CredentialType`. Node types are `<namespace>.<name>`; `core` and `pi` are reserved.
- Plugins get only `ExecuteContext` / `TriggerContext`; no imports from Pi Web.
- Items and everything passed through the contexts stay JSON-serialisable (binary data as refs).
- Test with `runNode(node, { parameters, items, credentials })` and `runTrigger(node, { parameters })`.

`examples/hello-plugin` is a complete plugin with an action node, a trigger, a credential type and
tests; copy it as a starting point. Loading plugin packages in Pi Web (Settings › Plugins) comes
with P7; `lib/workflows/plugins/loader.ts` is the loader it will use.
