// Fails the typecheck when the SDK's frozen contract and Pi Web's own drift apart: a plugin node
// typed with the SDK must be one Pi Web accepts, and Pi Web's contexts must be what the SDK promises.
import type { ExecuteContext as AppExecuteContext, NodeType as AppNodeType } from "../../workflows/src/node-types.ts";
import type { TriggerContext as AppTriggerContext } from "../../workflows/src/trigger-node-types.ts";
import type { ExecuteContext, NodeType } from "../src/node-types.ts";
import type { TriggerContext } from "../src/trigger-node-types.ts";

export function pluginNodeIsAccepted(node: NodeType): AppNodeType {
  return node;
}

export function appContextIsWhatPluginsGet(ctx: AppExecuteContext): ExecuteContext {
  return ctx;
}

export function appTriggerContextIsWhatPluginsGet(ctx: AppTriggerContext): TriggerContext {
  return ctx;
}
