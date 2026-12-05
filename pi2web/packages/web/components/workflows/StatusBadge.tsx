// [agentic-fork] Execution status as symbol plus text (09-ui.md §2.2, §12: never colour alone).

import { useI18n } from "@/hooks/useI18n";
import type { ExecutionStatus } from "@/lib/workflows/types";
import { STATUS_ICON } from "@/lib/workflows/client/format";
import { Spinner, WfIcon } from "./icons";

export function ExecutionStatusBadge({ status, compact = false }: { status: ExecutionStatus; compact?: boolean }) {
  const { t } = useI18n();
  const label = t(`workflows.status.${status}`);
  return (
    <span className={`wf-status wf-status-${status}`} title={label}>
      {status === "running" ? <Spinner size={12} /> : <WfIcon name={STATUS_ICON[status]} size={12} />}
      {compact ? <span className="wf-sr-only">{label}</span> : <span>{label}</span>}
    </span>
  );
}
