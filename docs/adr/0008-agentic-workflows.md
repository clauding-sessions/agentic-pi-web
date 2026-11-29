# 0008 — Agentic workflows as a fork feature on top of normal Pi sessions

## Status

Accepted for the fork. Phase P0 implemented; the remaining phases follow [the plan](../plans/agentic-workflows.md).

## Context

The fork wants n8n-style workflows whose agent steps are Pi agents with their own prompt, model, subagents, skills, MCP servers and tools, started by triggers and fully traceable. Upstream's CONTRIBUTING.md rules out schedulers and new operating modes, so this never goes upstream and must stay easy to merge with upstream releases.

## Decision

1. **Isolated in its own directories.** `lib/workflows/**`, `app/api/workflows/**` and, later, `app/workflows/**` and `components/workflows/**`. Upstream files change only at marked `[agentic-fork]` lines.
2. **An agent step is a normal Pi session.** It is created with `startRpcSession()`, carries a `pi-web:workflow-run` entry and is listed, opened and steered like any session. pi itself is not patched.
3. **n8n's structure, our type names.** Workflow JSON, connections, items, paired items, expressions and the v1 execution order follow n8n, so concepts and later imports carry over; node types are `core.*` and `pi.*`. No n8n code or assets are used (Sustainable Use License).
4. **Files plus SQLite.** Workflow definitions are JSON files (diffable, versionable); executions, versions and the index live in `node:sqlite`, which needs no native module.
5. **One node contract for built-ins and plugins.** Built-in nodes register through the same `NodeType` interface plugins will use, so the plugin API is exercised from the first day.
6. **Expressions in a separate realm.** `node:vm` with string code generation off and JSON-only crossing; accepted as a stability guard, not a security boundary, for a single-user instance.

## Consequences

- The engine is testable without Next or the SDK; agent nodes are tested against the real SDK with a fake provider.
- Routes must not rely on `instanceof` for objects the shared service created (Turbopack bundles routes separately).
- Single process: AgentSessions live in the Pi Web process, so there is no queue mode with workers.
