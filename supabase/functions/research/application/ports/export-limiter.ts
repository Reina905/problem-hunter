import type { Owner } from "../../domain/owner.ts";

export const EXPORT_KINDS = ["opportunity_file", "kiro_spec"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export interface ExportUsageRequest {
  readonly owner: Owner;
  readonly periodStart: Date;
  readonly sessionId: string;
  readonly opportunityId: string;
  readonly kind: ExportKind;
  readonly limit: number;
}

export type ExportUsageDecision =
  | {
      readonly decision: "allowed";
      readonly repeat: boolean;
      readonly count: number;
      readonly limit: number;
    }
  | { readonly decision: "denied"; readonly count: number; readonly limit: number };

/** Checks and records in one atomic step per owner. Never trusts a client identifier. */
export interface ExportLimiter {
  record(request: ExportUsageRequest): Promise<ExportUsageDecision>;
}
