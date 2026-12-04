import { z } from "zod";

import { AuditStatusSchema, ClaimTypeSchema } from "./evidence-enums.ts";
import { ProgressViewSchema } from "./progress-view.ts";
import { HttpUrlSchema } from "./results-view.ts";
import { SessionViewSchema } from "./session-view.ts";
import { SourceTypeSchema } from "./source-type.ts";

/**
 * Schemas of the Application spec: research creation and save, the library,
 * the Product_Specification, and the Kiro spec export. Every object is strict
 * and every string and array is bounded. No schema defines a field for markup,
 * an owner, a credential hash, checkpoint state, prompt text, or cache data.
 * The only credential field is `anonymousCredential` of the upstream
 * `research-create` body, which only the Credential_Proxy parses.
 */

const id = z.string().uuid();
const isoUtc = z.string().datetime();

export const CONTENT_KINDS = ["fact", "interpretation", "estimate", "hypothesis"] as const;
export const ContentKindSchema = z.enum(CONTENT_KINDS);
export type ContentKind = z.infer<typeof ContentKindSchema>;

export const PROGRESS_TOPIC_PATTERN =
  /^progress:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const researchCreateShape = {
  session: SessionViewSchema,
  progress: ProgressViewSchema,
  progressTopic: z.string().regex(PROGRESS_TOPIC_PATTERN).optional(),
  anonymousExpiresAt: isoUtc.optional(),
};

/** Upstream body of research-create. Only the Credential_Proxy parses it. */
export const ResearchCreateResponseSchema = z
  .strictObject({
    ...researchCreateShape,
    anonymousCredential: z.string().min(1).max(256).optional(),
  })
  .refine(
    (body) => body.anonymousCredential === undefined || body.anonymousExpiresAt !== undefined,
    { error: "credential_without_expiry" },
  );
export type ResearchCreateResponse = z.infer<typeof ResearchCreateResponseSchema>;

/** What reaches a component. Strict, so a body that still holds `anonymousCredential` fails. */
export const ResearchCreateClientResponseSchema = z.strictObject(researchCreateShape);
export type ResearchCreateClientResponse = z.infer<typeof ResearchCreateClientResponseSchema>;

export const ResearchSaveRequestSchema = z.strictObject({ sessionId: id });
export type ResearchSaveRequest = z.infer<typeof ResearchSaveRequestSchema>;

export const ResearchSaveResponseSchema = z.strictObject({
  session: SessionViewSchema.refine((session) => session.isSaved, { error: "not_saved" }),
});
export type ResearchSaveResponse = z.infer<typeof ResearchSaveResponseSchema>;

export const ResearchDeleteRequestSchema = z.strictObject({ sessionId: id });
export type ResearchDeleteRequest = z.infer<typeof ResearchDeleteRequestSchema>;

export const ResearchDeleteResponseSchema = z.strictObject({
  deleted: z.literal(true),
  sessionId: id,
});
export type ResearchDeleteResponse = z.infer<typeof ResearchDeleteResponseSchema>;

export const LIBRARY_PAGE_ITEMS_MAX = 50;
export const LibraryPageSchema = z.strictObject({
  items: z.array(SessionViewSchema).max(LIBRARY_PAGE_ITEMS_MAX),
  nextCursor: z.string().min(1).max(200).nullable(),
});
export type LibraryPage = z.infer<typeof LibraryPageSchema>;

export const SPECIFICATION_SECTION_KEYS = [
  "product_overview",
  "problem_statement",
  "target_users",
  "value_proposition",
  "user_personas",
  "functional_requirements",
  "core_features",
  "user_stories",
  "acceptance_criteria",
  "main_workflows",
  "non_functional_requirements",
  "technical_considerations",
  "evidence_and_assumptions",
] as const;
export type SpecificationSectionKey = (typeof SPECIFICATION_SECTION_KEYS)[number];

export const ReferenceSetSchema = z.strictObject({
  painPointId: id,
  claimIds: z.array(id).max(200),
  sourceIds: z.array(id).max(200),
});
export type ReferenceSet = z.infer<typeof ReferenceSetSchema>;

export const SpecificationItemSchema = z.strictObject({
  kind: ContentKindSchema,
  text: z.string().min(1).max(1000),
  origin: z.enum(["research", "template"]),
  references: ReferenceSetSchema,
});
export type SpecificationItem = z.infer<typeof SpecificationItemSchema>;

export const SpecificationSectionSchema = z.strictObject({
  key: z.enum(SPECIFICATION_SECTION_KEYS),
  /** An empty list means the research holds no data for the section. */
  items: z.array(SpecificationItemSchema).max(150),
});
export type SpecificationSection = z.infer<typeof SpecificationSectionSchema>;

export const SpecificationSourceSchema = z.strictObject({
  sourceId: id,
  sourceType: SourceTypeSchema,
  url: HttpUrlSchema,
  title: z.string().max(300).nullable(),
  /** Distinct Audit_Statuses of the claims the source supports. */
  claimAuditStatuses: z.array(AuditStatusSchema).max(5),
});
export type SpecificationSource = z.infer<typeof SpecificationSourceSchema>;

export const SpecificationClaimSchema = z.strictObject({
  claimId: id,
  claimType: ClaimTypeSchema,
  auditStatus: AuditStatusSchema,
});
export type SpecificationClaim = z.infer<typeof SpecificationClaimSchema>;

export const ProductSpecificationSchema = z.strictObject({
  generator: z.strictObject({
    kind: z.literal("deterministic"),
    version: z.number().int().positive(),
  }),
  opportunityId: id,
  painPointId: id,
  /** Equals the `updatedAt` of the completed session, so output is deterministic. */
  generatedAt: isoUtc,
  opportunityAuditStatus: AuditStatusSchema,
  sections: z
    .array(SpecificationSectionSchema)
    .length(SPECIFICATION_SECTION_KEYS.length)
    .refine(
      (sections) =>
        sections.every((section, index) => section.key === SPECIFICATION_SECTION_KEYS[index]),
      { error: "section_order" },
    ),
  sources: z.array(SpecificationSourceSchema).max(200),
  claims: z.array(SpecificationClaimSchema).max(200),
});
export type ProductSpecification = z.infer<typeof ProductSpecificationSchema>;

export const SpecificationRequestSchema = z.strictObject({
  sessionId: id,
  opportunityId: id,
  format: z.enum(["json", "markdown"]),
});
export type SpecificationRequest = z.infer<typeof SpecificationRequestSchema>;

export const SpecificationResponseSchema = z.strictObject({
  specification: ProductSpecificationSchema,
});
export type SpecificationResponse = z.infer<typeof SpecificationResponseSchema>;

export const KiroExportRequestSchema = z.strictObject({ sessionId: id, opportunityId: id });
export type KiroExportRequest = z.infer<typeof KiroExportRequestSchema>;

export const KIRO_DOCUMENT_NAMES = ["requirements.md", "design.md", "tasks.md"] as const;
export const KIRO_DOCUMENT_MAX_CHARS = 262_144;
export const OPPORTUNITY_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const documentName = z
  .string()
  .max(32)
  .refine(
    (name) =>
      !name.includes("/") && !name.includes("\\") && !name.includes("..") && !name.startsWith("."),
    { error: "unsafe_name" },
  )
  .pipe(z.enum(KIRO_DOCUMENT_NAMES));

export const KiroSpecExportSchema = z.strictObject({
  slug: z.string().min(1).max(48).regex(OPPORTUNITY_SLUG_PATTERN),
  documents: z
    .array(
      z.strictObject({
        name: documentName,
        content: z.string().min(1).max(KIRO_DOCUMENT_MAX_CHARS),
      }),
    )
    .length(KIRO_DOCUMENT_NAMES.length)
    .refine((docs) => docs.every((doc, index) => doc.name === KIRO_DOCUMENT_NAMES[index]), {
      error: "document_order",
    }),
});
export type KiroSpecExport = z.infer<typeof KiroSpecExportSchema>;
