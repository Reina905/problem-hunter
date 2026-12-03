import type { FailureCode, SessionStatus } from "@problem-hunter/contracts";

export { FAILURE_CODES } from "@problem-hunter/contracts";
export type { FailureCode } from "@problem-hunter/contracts";

export interface FailureRecord {
  readonly code: FailureCode;
  /** The Session_Status held immediately before the failing transition. */
  readonly failedAtStatus: SessionStatus;
}
