// Pi Session Trigger (07-triggers.md §7): starts a workflow when a pi session in one of the
// chosen projects starts, finishes a run or fails, in Pi2Web or in the pi CLI.

import { closeSync, openSync, readSync } from "node:fs";
import { resolve, sep } from "node:path";
import { WorkflowError } from "../errors.ts";
import { workflowHost } from "../host.ts";
import type { NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";
import { subscribeSessionEvents, type SessionEvent } from "../triggers/session-events.ts";
import { WORKFLOW_RUN_META_TYPE } from "@pi2web/shared/workflow-session";
import { listParam } from "../parameters.ts";

/** Header and first entries of a session file: subagent (parentSession) or workflow run. */
export function sessionOrigin(path: string): { subagent: boolean; workflow: boolean } {
  let text: string;
  try {
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(16 * 1024);
      const read = readSync(fd, buffer, 0, buffer.length, 0);
      text = buffer.subarray(0, read).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return { subagent: false, workflow: false };
  }
  const lines = text.split("\n").slice(0, 8);
  let subagent = false;
  let workflow = false;
  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as { type?: string; parentSession?: unknown; customType?: string };
      if (entry.type === "session" && typeof entry.parentSession === "string" && entry.parentSession) subagent = true;
      if (entry.type === "custom" && entry.customType === WORKFLOW_RUN_META_TYPE) workflow = true;
    } catch {
      // a partial last line
    }
  }
  return { subagent, workflow };
}

function inProjects(cwd: string, projects: readonly string[]): boolean {
  if (projects.length === 0) return true;
  const target = resolve(cwd);
  return projects.some((project) => {
    const root = resolve(project);
    return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
  });
}

export const sessionTrigger: NodeType = {
  apiVersion: 1,
  name: "sessionTrigger",
  displayName: "Pi Session Trigger",
  description: "Runs when a Pi session (in Pi2Web or the pi CLI) finishes, fails, starts or gets expensive",
  icon: "builtin:chat",
  group: ["trigger"],
  aliases: ["session", "chat", "agent finished", "run finished"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "events",
      displayName: "Events",
      type: "multiOptions",
      default: ["runFinished"],
      required: true,
      options: [
        { name: "Run finished", value: "runFinished" },
        { name: "Run failed", value: "runFailed" },
        { name: "Session created", value: "sessionCreated" },
        { name: "Cost threshold reached", value: "costThreshold" },
      ],
    },
    { name: "projects", displayName: "Projects", type: "string", default: "", placeholder: "Empty: all projects", typeOptions: { loadOptionsMethod: "projects" }, hint: "One folder per line" },
    { name: "costThresholdUsd", displayName: "Cost threshold (USD)", type: "number", default: 1, typeOptions: { minValue: 0, numberPrecision: 2 }, displayOptions: { show: { events: ["costThreshold"] } } },
    { name: "includeWorkflowSessions", displayName: "Include workflow sessions", type: "boolean", default: false },
    { name: "includeSubagents", displayName: "Include subagents", type: "boolean", default: false },
    { name: "includeCliSessions", displayName: "Include sessions of the pi CLI", type: "boolean", default: true },
  ],
  trigger: {
    async manualTrigger() {
      return [{ json: { event: "runFinished", sessionId: "example", sessionPath: "", cwd: "", name: "Example session", model: "", lastAssistantText: "Done.", costUsd: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } }];
    },
    async activate(ctx) {
      const events = new Set(listParam(ctx.getNodeParameter("events", ["runFinished"])));
      if (events.size === 0) throw new WorkflowError("invalid_parameter", "Choose at least one event");
      const projects = listParam(ctx.getNodeParameter("projects", ""));
      const threshold = Number(ctx.getNodeParameter("costThresholdUsd", 1));
      const includeWorkflow = ctx.getNodeParameter<boolean>("includeWorkflowSessions", false);
      const includeSubagents = ctx.getNodeParameter<boolean>("includeSubagents", false);
      const fired = new Set<string>(((ctx.getState().cursor as { costFired?: string[] } | undefined)?.costFired ?? []).slice(-1000));

      const accept = (event: SessionEvent): boolean => {
        if (!inProjects(event.cwd, projects)) return false;
        if (!includeWorkflow || !includeSubagents) {
          const origin = sessionOrigin(event.sessionPath);
          if (!includeWorkflow && origin.workflow) return false;
          if (!includeSubagents && origin.subagent) return false;
        }
        return true;
      };
      const item = (event: SessionEvent, kind: string): Item => ({
        json: { ...event, event: kind } as unknown as Record<string, unknown>,
      });
      const includeCli = ctx.getNodeParameter<boolean>("includeCliSessions", true) !== false;
      const releaseCli = includeCli ? await cliWatcher() : undefined;
      const unsubscribe = subscribeSessionEvents((event) => {
        if (event.source === "cli" && !includeCli) return;
        if (!accept(event)) return;
        if (events.has(event.event)) void ctx.emit([item(event, event.event)], { dedupeKey: `${event.event}:${event.sessionId}:${event.at}` });
        if (events.has("costThreshold") && event.event !== "sessionCreated" && event.costUsd >= threshold && !fired.has(event.sessionId)) {
          fired.add(event.sessionId);
          ctx.setState({ cursor: { costFired: [...fired].slice(-1000) } });
          void ctx.emit([item(event, "costThreshold")], { dedupeKey: `cost:${event.sessionId}` });
        }
      });
      return {
        deactivate: () => {
          unsubscribe();
          releaseCli?.();
        },
      };
    },
  },
};

/** The shared watcher of session files the pi CLI writes (triggers/cli-sessions.ts); none without the host's folder. */
async function cliWatcher(): Promise<() => void> {
  const cli = workflowHost().cliSessions;
  if (!cli) return () => {};
  const { acquireCliSessionWatcher } = await import("../triggers/cli-sessions.ts");
  return acquireCliSessionWatcher({ sessionsDir: cli.sessionsDir, isPiWebSession: (sessionId) => cli.isServerSession(sessionId) });
}
