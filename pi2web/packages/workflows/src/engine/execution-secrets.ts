// Values masked before anything of an execution is persisted: the start's own secrets and
// every credential value its nodes used (P7). One set per execution while it runs.
import { maskSecrets } from "../credentials/mask.ts";

export class ExecutionSecrets {
  private readonly byExecution = new Map<string, Set<string>>();

  /** Starts a run's set with the secrets its start brought along. */
  begin(executionId: string, initial: readonly string[] = []): Set<string> {
    const secrets = new Set(initial);
    this.byExecution.set(executionId, secrets);
    return secrets;
  }

  /** The run's set, created when it has none yet. */
  of(executionId: string): Set<string> {
    let secrets = this.byExecution.get(executionId);
    if (!secrets) {
      secrets = new Set();
      this.byExecution.set(executionId, secrets);
    }
    return secrets;
  }

  /** `value` with every secret of the run replaced. */
  mask<T>(executionId: string, value: T): T {
    return maskSecrets(value, this.of(executionId));
  }

  /** Drops the run's set once nothing of it is persisted anymore. */
  forget(executionId: string): void {
    this.byExecution.delete(executionId);
  }
}
