import type { AuditStatus } from "@problem-hunter/contracts";
import { Icon } from "../icons/Icon";
import { STATUS_BADGES } from "./label-tables.ts";
import "./labels.css";

export interface StatusBadgeProps {
  /** Shown exactly as received. The badge never derives, upgrades, or omits a status (Requirement 20.6). */
  readonly status: AuditStatus;
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const entry = STATUS_BADGES[status];
  return (
    <span
      role="img"
      aria-label={`Audit status: ${entry.text}`}
      className="status-badge"
      data-status={status}
      data-icon={entry.icon}
      style={{ display: "inline-flex", alignItems: "center", gap: "0.35em" }}
    >
      <Icon id={entry.icon} size={16} />
      <span aria-hidden="true">{entry.text}</span>
    </span>
  );
}
