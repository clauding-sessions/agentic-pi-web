// Agent runs (06 §10): the pi session each agent node item ran in, with its model, cost and
// status, per execution. Removed with their execution.

import type { DatabaseSync } from "node:sqlite";
import type { AgentRunRecord } from "../types.ts";

export class AgentRunRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Saves a run, or its new state when it was saved before. */
  upsert(run: AgentRunRecord): void {
    this.db.prepare(`INSERT INTO execution_agent_runs (execution_id, node_name, run_index, item_index, session_id, session_path,
        agent_profile, provider, model_id, status, cost_usd, tokens_input, tokens_output, started_at, stopped_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (execution_id, node_name, run_index, item_index) DO UPDATE SET
        session_id = excluded.session_id, session_path = excluded.session_path, agent_profile = excluded.agent_profile,
        provider = excluded.provider, model_id = excluded.model_id, status = excluded.status, cost_usd = excluded.cost_usd,
        tokens_input = excluded.tokens_input, tokens_output = excluded.tokens_output, stopped_at = excluded.stopped_at`).run(
      run.executionId, run.nodeName, run.runIndex, run.itemIndex, run.sessionId, run.sessionPath ?? null, run.agentProfile ?? null,
      run.provider ?? null, run.modelId ?? null, run.status, run.costUsd, run.tokensInput, run.tokensOutput, run.startedAt, run.stoppedAt ?? null,
    );
  }

  /** The execution's agent runs, oldest first. */
  forExecution(executionId: string): AgentRunRecord[] {
    const rows = this.db.prepare(`SELECT * FROM execution_agent_runs WHERE execution_id = ? ORDER BY started_at`).all(executionId) as Record<string, unknown>[];
    return rows.map((row) => ({
      executionId: row.execution_id as string,
      nodeName: row.node_name as string,
      runIndex: row.run_index as number,
      itemIndex: row.item_index as number,
      sessionId: row.session_id as string,
      ...(row.session_path ? { sessionPath: row.session_path as string } : {}),
      ...(row.agent_profile ? { agentProfile: row.agent_profile as string } : {}),
      ...(row.provider ? { provider: row.provider as string } : {}),
      ...(row.model_id ? { modelId: row.model_id as string } : {}),
      status: row.status as AgentRunRecord["status"],
      costUsd: row.cost_usd as number,
      tokensInput: row.tokens_input as number,
      tokensOutput: row.tokens_output as number,
      startedAt: row.started_at as string,
      ...(row.stopped_at ? { stoppedAt: row.stopped_at as string } : {}),
    }));
  }

  /** The workflow run a session belongs to, for the chat's header (06 §10). */
  bySession(sessionId: string): AgentRunRecord | undefined {
    const row = this.db.prepare(`SELECT execution_id, node_name, run_index, item_index FROM execution_agent_runs WHERE session_id = ? LIMIT 1`).get(sessionId) as
      { execution_id: string; node_name: string; run_index: number; item_index: number } | undefined;
    if (!row) return undefined;
    return this.forExecution(row.execution_id).find((run) => run.nodeName === row.node_name && run.runIndex === row.run_index && run.itemIndex === row.item_index);
  }
}
