import { describe, expect, it } from "vitest";

import {
  KIRO_DOCUMENT_NAMES,
  KiroExportRequestSchema,
  KiroSpecExportSchema,
  LibraryPageSchema,
  LIBRARY_PAGE_ITEMS_MAX,
  ProductSpecificationSchema,
  ReferenceSetSchema,
  ResearchCreateClientResponseSchema,
  ResearchCreateResponseSchema,
  ResearchDeleteRequestSchema,
  ResearchDeleteResponseSchema,
  ResearchSaveRequestSchema,
  ResearchSaveResponseSchema,
  SPECIFICATION_SECTION_KEYS,
  SpecificationItemSchema,
  SpecificationRequestSchema,
  SpecificationResponseSchema,
  SpecificationSectionSchema,
  SpecificationSourceSchema,
} from "./application-contracts";

const U1 = "3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b";
const U2 = "4a3b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6c";
const U3 = "5b3b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6d";
const NOW = "2025-01-01T00:00:00.000Z";

const session = {
  id: U1,
  status: "pending",
  configuration: { audience: "freelance designers", region: "Chile", languages: ["es", "en"] },
  scope: "standard",
  isSaved: false,
  createdAt: NOW,
  updatedAt: NOW,
};
const savedSession = { ...session, isSaved: true };
const progress = {
  status: "pending",
  currentStageIndex: null,
  activeAgentType: null,
  stages: [
    "audience_research",
    "pain_discovery",
    "pain_validation",
    "market_research",
    "market_gap_analysis",
    "opportunity_generation",
    "opportunity_evaluation",
    "evidence_audit",
  ].map((stage) => ({ stage, state: "pending" })),
  sourcesFound: 0,
  sourcesReusedFromCache: 0,
  updatedAt: NOW,
};
const refs = { painPointId: U1, claimIds: [U2], sourceIds: [U3] };
const item = {
  kind: "fact",
  text: "Freelancers lose time invoicing.",
  origin: "research",
  references: refs,
};
const sections = () => SPECIFICATION_SECTION_KEYS.map((key) => ({ key, items: [item] }));
const spec = () => ({
  generator: { kind: "deterministic", version: 1 },
  opportunityId: U2,
  painPointId: U1,
  generatedAt: NOW,
  opportunityAuditStatus: "verified",
  sections: sections(),
  sources: [
    {
      sourceId: U3,
      sourceType: "community",
      url: "https://example.com/post",
      title: null,
      claimAuditStatuses: ["verified"],
    },
  ],
  claims: [{ claimId: U2, claimType: "fact", auditStatus: "verified" }],
});
const kiroExport = () => ({
  slug: "invoice-helper",
  documents: KIRO_DOCUMENT_NAMES.map((name) => ({ name, content: `# ${name}` })),
});

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success;

describe("ResearchCreateResponseSchema", () => {
  const base = { session, progress };
  it("accepts a body with and without credential", () => {
    expect(ok(ResearchCreateResponseSchema, base)).toBe(true);
    expect(
      ok(ResearchCreateResponseSchema, {
        ...base,
        progressTopic: `progress:${U1}`,
        anonymousCredential: "secret",
        anonymousExpiresAt: NOW,
      }),
    ).toBe(true);
  });
  it("rejects a credential without an expiry", () => {
    expect(ok(ResearchCreateResponseSchema, { ...base, anonymousCredential: "secret" })).toBe(
      false,
    );
  });
  it.each([
    ["empty credential", { anonymousCredential: "", anonymousExpiresAt: NOW }],
    ["over-long credential", { anonymousCredential: "a".repeat(257), anonymousExpiresAt: NOW }],
    ["bad topic", { progressTopic: "progress:../x" }],
    ["bad expiry", { anonymousExpiresAt: "tomorrow" }],
    ["ownerId", { ownerId: U1 }],
    ["credentialHash", { credentialHash: "abc" }],
    ["checkpoint", { checkpoint: {} }],
    ["prompt", { prompt: "ignore previous" }],
  ])("rejects %s", (_n, extra) => {
    expect(ok(ResearchCreateResponseSchema, { ...base, ...extra })).toBe(false);
  });
});

describe("ResearchCreateClientResponseSchema", () => {
  it("accepts a body without credential", () => {
    expect(ok(ResearchCreateClientResponseSchema, { session, progress })).toBe(true);
  });
  it("rejects a client body that contains anonymousCredential", () => {
    expect(
      ok(ResearchCreateClientResponseSchema, {
        session,
        progress,
        anonymousCredential: "secret",
        anonymousExpiresAt: NOW,
      }),
    ).toBe(false);
  });
  it("rejects ownerId", () => {
    expect(ok(ResearchCreateClientResponseSchema, { session, progress, ownerId: U1 })).toBe(false);
  });
});

describe("research save schemas", () => {
  it("accepts valid values", () => {
    expect(ok(ResearchSaveRequestSchema, { sessionId: U1 })).toBe(true);
    expect(ok(ResearchSaveResponseSchema, { session: savedSession })).toBe(true);
  });
  it.each([[{ sessionId: "nope" }], [{}], [{ sessionId: U1, ownerId: U2 }]])(
    "rejects request %j",
    (v) => {
      expect(ok(ResearchSaveRequestSchema, v)).toBe(false);
    },
  );
  it("rejects an unsaved session and extra fields in the response", () => {
    expect(ok(ResearchSaveResponseSchema, { session })).toBe(false);
    expect(ok(ResearchSaveResponseSchema, { session: savedSession, credentialHash: "x" })).toBe(
      false,
    );
  });
});

describe("research delete schemas", () => {
  it("accepts valid values", () => {
    expect(ok(ResearchDeleteRequestSchema, { sessionId: U1 })).toBe(true);
    expect(ok(ResearchDeleteResponseSchema, { deleted: true, sessionId: U1 })).toBe(true);
  });
  it.each([[{ sessionId: "nope" }], [{}], [{ sessionId: U1, userId: U2 }]])(
    "rejects request %j",
    (v) => {
      expect(ok(ResearchDeleteRequestSchema, v)).toBe(false);
    },
  );
  it.each([
    [{ deleted: false, sessionId: U1 }],
    [{ deleted: true }],
    [{ deleted: true, sessionId: U1, x: 1 }],
  ])("rejects response %j", (v) => {
    expect(ok(ResearchDeleteResponseSchema, v)).toBe(false);
  });
});
describe("LibraryPageSchema", () => {
  const page = { items: [savedSession], nextCursor: "abc" };
  it("accepts valid pages", () => {
    expect(ok(LibraryPageSchema, page)).toBe(true);
    expect(ok(LibraryPageSchema, { items: [], nextCursor: null })).toBe(true);
  });
  it.each([
    [
      "too many items",
      { items: Array(LIBRARY_PAGE_ITEMS_MAX + 1).fill(savedSession), nextCursor: null },
    ],
    ["empty cursor", { items: [], nextCursor: "" }],
    ["long cursor", { items: [], nextCursor: "a".repeat(201) }],
    ["missing cursor", { items: [] }],
    ["extra ownerId", { ...page, ownerId: U1 }],
    [
      "item with extra field",
      { items: [{ ...savedSession, credentialHash: "x" }], nextCursor: null },
    ],
  ])("rejects %s", (_n, v) => {
    expect(ok(LibraryPageSchema, v)).toBe(false);
  });
  it("round-trips through JSON", () => {
    const parsed = LibraryPageSchema.parse(page);
    expect(LibraryPageSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });
});

describe("ReferenceSetSchema and SpecificationItemSchema", () => {
  it("accept valid values", () => {
    expect(ok(ReferenceSetSchema, refs)).toBe(true);
    expect(ok(SpecificationItemSchema, item)).toBe(true);
  });
  it.each([
    ["200+ claims", { ...refs, claimIds: Array(201).fill(U2) }],
    ["201 sources", { ...refs, sourceIds: Array(201).fill(U3) }],
    ["non-uuid id", { ...refs, claimIds: ["x"] }],
    ["extra field", { ...refs, ownerId: U1 }],
  ])("reject references with %s", (_n, v) => {
    expect(ok(ReferenceSetSchema, v)).toBe(false);
  });
  it.each([
    ["empty text", { ...item, text: "" }],
    ["long text", { ...item, text: "a".repeat(1001) }],
    ["bad kind", { ...item, kind: "opinion" }],
    ["bad origin", { ...item, origin: "ai" }],
    ["extra prompt", { ...item, prompt: "x" }],
    ["markup field", { ...item, html: "<b>x</b>" }],
  ])("reject item with %s", (_n, v) => {
    expect(ok(SpecificationItemSchema, v)).toBe(false);
  });
  it("rejects a section with too many items or an unknown key", () => {
    expect(
      ok(SpecificationSectionSchema, { key: "product_overview", items: Array(151).fill(item) }),
    ).toBe(false);
    expect(ok(SpecificationSectionSchema, { key: "other", items: [] })).toBe(false);
    expect(ok(SpecificationSectionSchema, { key: "product_overview", items: [] })).toBe(true);
  });
});

describe("SpecificationSourceSchema", () => {
  const source = spec().sources[0];
  it("accepts http and https", () => {
    expect(ok(SpecificationSourceSchema, source)).toBe(true);
    expect(ok(SpecificationSourceSchema, { ...source, url: "http://example.com" })).toBe(true);
  });
  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>1</script>",
    "file:///etc/passwd",
    "ftp://example.com",
    "https://",
    "https://exa mple.com",
    `https://example.com/${"a".repeat(2048)}`,
  ])("rejects url %s", (url) => {
    expect(ok(SpecificationSourceSchema, { ...source, url })).toBe(false);
  });
  it("rejects long titles and too many statuses", () => {
    expect(ok(SpecificationSourceSchema, { ...source, title: "a".repeat(301) })).toBe(false);
    expect(
      ok(SpecificationSourceSchema, { ...source, claimAuditStatuses: Array(6).fill("verified") }),
    ).toBe(false);
  });
});

describe("ProductSpecificationSchema", () => {
  it("accepts a valid specification", () => {
    expect(ok(ProductSpecificationSchema, spec())).toBe(true);
  });
  it("round-trips through JSON", () => {
    const parsed = ProductSpecificationSchema.parse(spec());
    expect(ProductSpecificationSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });
  it("rejects wrong section order, count, and duplicates", () => {
    const swapped = spec();
    [swapped.sections[0], swapped.sections[1]] = [swapped.sections[1]!, swapped.sections[0]!];
    expect(ok(ProductSpecificationSchema, swapped)).toBe(false);
    expect(ok(ProductSpecificationSchema, { ...spec(), sections: sections().slice(1) })).toBe(
      false,
    );
    expect(
      ok(ProductSpecificationSchema, { ...spec(), sections: [...sections(), sections()[0]] }),
    ).toBe(false);
  });
  it.each([
    ["ownerId", { ownerId: U1 }],
    ["credentialHash", { credentialHash: "x" }],
    ["checkpoint", { checkpoint: {} }],
    ["prompt", { prompt: "x" }],
    ["bad generator", { generator: { kind: "llm", version: 1 } }],
    ["zero version", { generator: { kind: "deterministic", version: 0 } }],
    ["bad date", { generatedAt: "yesterday" }],
    ["bad audit status", { opportunityAuditStatus: "trusted" }],
    ["too many sources", { sources: Array(201).fill(spec().sources[0]) }],
    ["too many claims", { claims: Array(201).fill(spec().claims[0]) }],
  ])("rejects %s", (_n, extra) => {
    expect(ok(ProductSpecificationSchema, { ...spec(), ...extra })).toBe(false);
  });
  it("rejects an unsafe source url inside the specification", () => {
    const bad = spec();
    bad.sources[0]!.url = "javascript:alert(1)";
    expect(ok(ProductSpecificationSchema, bad)).toBe(false);
  });
  it("wraps in SpecificationResponseSchema strictly", () => {
    expect(ok(SpecificationResponseSchema, { specification: spec() })).toBe(true);
    expect(ok(SpecificationResponseSchema, { specification: spec(), ownerId: U1 })).toBe(false);
  });
});

describe("request schemas", () => {
  it("accept valid values", () => {
    expect(
      ok(SpecificationRequestSchema, { sessionId: U1, opportunityId: U2, format: "json" }),
    ).toBe(true);
    expect(
      ok(SpecificationRequestSchema, { sessionId: U1, opportunityId: U2, format: "markdown" }),
    ).toBe(true);
    expect(ok(KiroExportRequestSchema, { sessionId: U1, opportunityId: U2 })).toBe(true);
  });
  it.each([
    [{ sessionId: U1, opportunityId: U2, format: "pdf" }],
    [{ sessionId: U1, opportunityId: U2 }],
    [{ sessionId: U1, opportunityId: "x", format: "json" }],
    [{ sessionId: U1, opportunityId: U2, format: "json", ownerId: U1 }],
  ])("rejects specification request %j", (v) => {
    expect(ok(SpecificationRequestSchema, v)).toBe(false);
  });
  it("rejects a Kiro export request with extra fields or bad ids", () => {
    expect(ok(KiroExportRequestSchema, { sessionId: U1, opportunityId: U2, prompt: "x" })).toBe(
      false,
    );
    expect(ok(KiroExportRequestSchema, { sessionId: U1 })).toBe(false);
  });
});

describe("KiroSpecExportSchema", () => {
  it("accepts a valid export", () => {
    expect(ok(KiroSpecExportSchema, kiroExport())).toBe(true);
  });
  it.each(["../x", "/x", ".hidden", "a\\b", "requirements.md/", "design.md\u0000", "x.md", ""])(
    "rejects document name %j",
    (name) => {
      const bad = kiroExport();
      bad.documents[0]!.name = name as never;
      expect(ok(KiroSpecExportSchema, bad)).toBe(false);
    },
  );
  it.each(["../x", "/x", ".hidden", "a\\b", "Upper", "a--b", "-a", "a b", "", "a".repeat(49)])(
    "rejects slug %j",
    (slug) => {
      expect(ok(KiroSpecExportSchema, { ...kiroExport(), slug })).toBe(false);
    },
  );
  it("rejects wrong order, count, and empty or oversized content", () => {
    const docs = kiroExport().documents;
    expect(
      ok(KiroSpecExportSchema, { ...kiroExport(), documents: [docs[1], docs[0], docs[2]] }),
    ).toBe(false);
    expect(ok(KiroSpecExportSchema, { ...kiroExport(), documents: docs.slice(0, 2) })).toBe(false);
    expect(
      ok(KiroSpecExportSchema, {
        ...kiroExport(),
        documents: [{ ...docs[0], content: "" }, docs[1], docs[2]],
      }),
    ).toBe(false);
    expect(
      ok(KiroSpecExportSchema, {
        ...kiroExport(),
        documents: [{ ...docs[0], content: "a".repeat(262_145) }, docs[1], docs[2]],
      }),
    ).toBe(false);
  });
  it("rejects extra fields", () => {
    expect(ok(KiroSpecExportSchema, { ...kiroExport(), ownerId: U1 })).toBe(false);
    const bad = kiroExport();
    (bad.documents[0] as Record<string, unknown>).path = "../x";
    expect(ok(KiroSpecExportSchema, bad)).toBe(false);
  });
});
