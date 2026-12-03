import { z } from "zod";
import { noUrlDeep } from "../shared/no-url.ts";
import type { ExcerptJudgment } from "../../../domain/evidence/claim-status.ts";

/**
 * Evidence Auditor Output_Schema (Requirements 9.4, 9.9, 20.6).
 * The model judges (claim, evidence) pairs only. It never supplies an Audit_Status, a
 * Confidence_Level, or a source accessibility: the Domain_Layer derives them. Claims and
 * Evidence_Records are referenced by the handles supplied in the request (K01..., E01...),
 * never by URL or database identifier.
 */
export const CLAIM_JUDGMENTS_SCHEMA_VERSION = 1;
/** One batch fits LLM_MAX_INPUT_CHARS (DD11). The ceiling bounds the output regardless. */
export const MAX_JUDGMENTS_PER_OUTPUT = 60;

/** Same values as `ExcerptJudgment` in domain/evidence/claim-status.ts. */
export const EXCERPT_JUDGMENT_VALUES = [
  "entails",
  "partially_supports",
  "does_not_support",
  "contradicts",
] as const satisfies readonly ExcerptJudgment[];
export const ExcerptJudgmentSchema = z.enum(EXCERPT_JUDGMENT_VALUES);

const claimHandle = z.string().regex(/^K\d{2,4}$/);
const evidenceHandle = z.string().regex(/^E\d{2,4}$/);

export const PairJudgmentSchema = z
  .object({
    claim: claimHandle,
    evidence: evidenceHandle,
    judgment: ExcerptJudgmentSchema,
  })
  .strict();
export type PairJudgment = z.infer<typeof PairJudgmentSchema>;

export const ClaimJudgmentsOutputSchema = noUrlDeep(
  z
    .object({
      schemaVersion: z.literal(CLAIM_JUDGMENTS_SCHEMA_VERSION),
      insufficientEvidence: z.boolean(),
      judgments: z.array(PairJudgmentSchema).max(MAX_JUDGMENTS_PER_OUTPUT),
    })
    .strict()
    .superRefine((output, ctx) => {
      const seen = new Set<string>();
      output.judgments.forEach((pair, index) => {
        const key = `${pair.claim}|${pair.evidence}`;
        if (seen.has(key)) {
          ctx.addIssue({
            code: "custom",
            path: ["judgments", index],
            message: "duplicate pair judgment",
          });
        }
        seen.add(key);
      });
    }),
);
export type ClaimJudgmentsOutput = z.infer<typeof ClaimJudgmentsOutputSchema>;
