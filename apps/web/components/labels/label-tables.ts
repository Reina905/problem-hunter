import type { AuditStatus, ContentKind } from "@problem-hunter/contracts";
import type { IconId } from "../icons/Icon";

export type BorderStyleId = "solid" | "double" | "dotted" | "dashed";

export interface KindMarkerEntry {
  readonly label: string;
  readonly icon: IconId;
  readonly border: BorderStyleId;
  /** Border width in px. At least 2; `double` uses 3 so both lines show (Requirement 20.1). */
  readonly borderWidthPx: number;
  readonly description: string;
}

export interface StatusBadgeEntry {
  readonly text: string;
  readonly icon: IconId;
  readonly description: string;
}

export const KIND_ORDER: readonly ContentKind[] = Object.freeze([
  "fact",
  "interpretation",
  "estimate",
  "hypothesis",
]);

export const STATUS_ORDER: readonly AuditStatus[] = Object.freeze([
  "verified",
  "partially_supported",
  "unsupported",
  "contradicted",
  "needs_review",
]);

export const KIND_MARKERS: Readonly<Record<ContentKind, KindMarkerEntry>> = Object.freeze({
  fact: Object.freeze({
    label: "Fact",
    icon: "check-circle",
    border: "solid",
    borderWidthPx: 2,
    description: "A statement quoted or taken directly from a collected source.",
  }),
  interpretation: Object.freeze({
    label: "Interpretation",
    icon: "speech-bubble",
    border: "double",
    borderWidthPx: 3,
    description: "An AI-synthesized reading of the evidence, not a documented fact.",
  }),
  estimate: Object.freeze({
    label: "AI estimate",
    icon: "gauge",
    border: "dotted",
    borderWidthPx: 2,
    description: "A value estimated by AI, not a measurement.",
  }),
  hypothesis: Object.freeze({
    label: "Hypothesis",
    icon: "question-mark",
    border: "dashed",
    borderWidthPx: 2,
    description: "An assumption to validate before relying on it.",
  }),
});

export const STATUS_BADGES: Readonly<Record<AuditStatus, StatusBadgeEntry>> = Object.freeze({
  verified: Object.freeze({
    text: "Verified",
    icon: "seal-check",
    description:
      "The automated audit found supporting evidence. This is not a guarantee that the claim is true.",
  }),
  partially_supported: Object.freeze({
    text: "Partially Supported",
    icon: "circle-half",
    description: "Some of the evidence supports the claim, but not enough to verify it.",
  }),
  unsupported: Object.freeze({
    text: "Unsupported",
    icon: "circle-dashed",
    description: "The audit found no supporting evidence for the claim.",
  }),
  contradicted: Object.freeze({
    text: "Contradicted",
    icon: "octagon-cross",
    description: "The audit found evidence that conflicts with the claim.",
  }),
  needs_review: Object.freeze({
    text: "Needs Review",
    icon: "magnifier",
    description: "The audit could not decide. A person should review the evidence.",
  }),
});
