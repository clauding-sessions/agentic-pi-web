// [agentic-fork] "Debug in editor" (A4.2): the executions view hands an execution id to the editor,
// which pins that run's outputs. Module state of the client: the editor is reached by an in-app
// navigation, so nothing has to survive a reload.

let pending: { workflowId: string; executionId: string } | null = null;

export function requestDebugInEditor(workflowId: string, executionId: string): void {
  pending = { workflowId, executionId };
}

export function takeDebugRequest(workflowId: string): string | null {
  if (!pending || pending.workflowId !== workflowId) return null;
  const { executionId } = pending;
  pending = null;
  return executionId;
}
