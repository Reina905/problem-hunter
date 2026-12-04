import { KiroSpecExportSchema, ProductSpecificationSchema } from "@problem-hunter/contracts";
import type { ProductSpecification, SessionView } from "@problem-hunter/contracts";
import { exportPeriod } from "../../domain/export/export-period.ts";
import {
  checkOpportunityFile,
  renderOpportunityFile,
} from "../../domain/export/opportunity-file.ts";
import { opportunitySlug } from "../../domain/export/opportunity-slug.ts";
import { renderKiroExport, validateKiroExport } from "../../domain/export/kiro-export.ts";
import {
  checkReferenceIntegrity,
  checkTraceConsistency,
  composeProductSpecification,
} from "../../domain/export/specification-composer.ts";
import { kiroArchiveEntries, writeStoreZip } from "../../domain/export/zip-writer.ts";
import { validatePersona } from "../../domain/evidence/persona.ts";
import type { Owner } from "../../domain/owner.ts";
import type { Principal } from "../../domain/principal.ts";
import type { ApplicationSettings } from "../application-settings.ts";
import { ApplicationError } from "../errors.ts";
import type { Clock } from "../ports/clock.ts";
import type { ExportKind, ExportLimiter } from "../ports/export-limiter.ts";
import type { ResultsReader } from "../ports/results-reader.ts";

/** Raised when the limiter denies a new export. The route maps it to `429 LIMIT_EXCEEDED`. */
export class ExportLimitExceededError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("EXPORT_LIMIT_EXCEEDED");
    this.name = "ExportLimitExceededError";
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

export interface ExportOpportunityDeps {
  /** The Spec 02 owner-scoped lookup. Missing or foreign sessions are the same `NOT_FOUND`. */
  readonly getResearchStatus: (sessionId: string, principal: Principal) => Promise<SessionView>;
  readonly resolveOwner: (principal: Principal) => Promise<Owner>;
  readonly reader: Pick<ResultsReader, "opportunityDetail" | "traceBundle">;
  readonly limiter: ExportLimiter;
  readonly clock: Clock;
  readonly settings: ApplicationSettings;
}

export interface ExportDocument {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: string;
}

export interface ExportOpportunity {
  /** JSON view. Records no usage. */
  specification(
    sessionId: string,
    opportunityId: string,
    principal: Principal,
  ): Promise<ProductSpecification>;
  opportunityFile(
    sessionId: string,
    opportunityId: string,
    principal: Principal,
  ): Promise<ExportDocument>;
  kiroArchive(
    sessionId: string,
    opportunityId: string,
    principal: Principal,
  ): Promise<ExportDocument>;
}

interface Prepared {
  readonly session: SessionView;
  readonly spec: ProductSpecification;
  readonly name: string;
  readonly opportunityId: string;
}

/** Database and unexpected failures never reach the caller with detail. */
async function guarded<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError("INTERNAL_ERROR", error);
  }
}

export function makeExportOpportunity(deps: ExportOpportunityDeps): ExportOpportunity {
  const { reader, settings } = deps;

  async function prepare(
    sessionId: string,
    opportunityId: string,
    principal: Principal,
  ): Promise<Prepared> {
    // 1. Owner-scoped lookup. Nothing is read for a missing or foreign session.
    const session = await deps.getResearchStatus(sessionId, principal);
    // 2. Only a completed session is exported.
    if (session.status !== "completed") throw new ApplicationError("RESEARCH_NOT_COMPLETE");
    // 3. Session-filtered reads. An Opportunity outside the session is invisible.
    const detail = await guarded(() => reader.opportunityDetail(session.id, opportunityId));
    if (detail === null) throw new ApplicationError("NOT_FOUND");
    const trace = await guarded(() => reader.traceBundle(session.id, opportunityId));
    // 4. Persisted data that disagree are a defect, not a client error.
    if (trace === null || !checkTraceConsistency(detail, trace).ok) {
      throw new ApplicationError("INTERNAL_ERROR");
    }
    // 5. A stored Persona that fails validation is withheld.
    const persona = validatePersona(detail.persona);
    // 6. Compose, then check schema and reference integrity.
    let spec: ProductSpecification;
    try {
      spec = composeProductSpecification(
        {
          ...detail,
          auditStatus: detail.auditStatus ?? "needs_review",
          persona: persona.ok ? persona.persona : null,
        },
        trace,
        {
          audience: session.configuration.audience,
          region: session.configuration.region,
          updatedAt: session.updatedAt,
        },
      );
    } catch (error) {
      throw new ApplicationError("INTERNAL_ERROR", error);
    }
    if (
      !ProductSpecificationSchema.safeParse(spec).success ||
      !checkReferenceIntegrity(spec, trace)
    ) {
      throw new ApplicationError("INTERNAL_ERROR");
    }
    return { session, spec, name: detail.name, opportunityId: detail.opportunityId };
  }

  /** Steps 8 and 9: resolve the owner, then check and record in one limiter call. */
  async function recordUsage(
    prepared: Prepared,
    principal: Principal,
    kind: ExportKind,
  ): Promise<void> {
    const owner = await deps.resolveOwner(principal);
    const period = exportPeriod(deps.clock.now().getTime(), settings.exportPeriodSeconds);
    let decision;
    try {
      decision = await deps.limiter.record({
        owner,
        periodStart: period.start,
        sessionId: prepared.session.id,
        opportunityId: prepared.opportunityId,
        kind,
        limit: owner.kind === "user" ? settings.exportLimitUser : settings.exportLimitAnonymous,
      });
    } catch {
      // No document is returned and no detail is kept (Requirement 35.5).
      throw new ApplicationError("INTERNAL_ERROR");
    }
    if (decision.decision === "denied") throw new ExportLimitExceededError(period.secondsRemaining);
  }

  const encoder = new TextEncoder();

  function renderFile(prepared: Prepared): Uint8Array {
    const markdown = renderOpportunityFile(prepared.spec);
    if (!checkOpportunityFile(markdown, prepared.spec))
      throw new ApplicationError("INTERNAL_ERROR");
    return encoder.encode(markdown);
  }

  function renderArchive(prepared: Prepared, slug: string): Uint8Array {
    const documents = renderKiroExport(prepared.spec);
    const shape = KiroSpecExportSchema.safeParse({
      slug,
      documents: [
        { name: "requirements.md", content: documents.requirements },
        { name: "design.md", content: documents.design },
        { name: "tasks.md", content: documents.tasks },
      ],
    });
    if (!shape.success) throw new ApplicationError("INTERNAL_ERROR");
    if (!validateKiroExport(documents, prepared.spec, settings.exportMaxBytes).ok) {
      throw new ApplicationError("INTERNAL_ERROR");
    }
    return writeStoreZip(kiroArchiveEntries(slug, documents));
  }

  async function exportDocument(
    sessionId: string,
    opportunityId: string,
    principal: Principal,
    kind: ExportKind,
  ): Promise<ExportDocument> {
    const prepared = await prepare(sessionId, opportunityId, principal);
    const slug = opportunitySlug(prepared.name, prepared.opportunityId);
    let bytes: Uint8Array;
    try {
      bytes = kind === "opportunity_file" ? renderFile(prepared) : renderArchive(prepared, slug);
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError("INTERNAL_ERROR", error);
    }
    if (bytes.length > settings.exportMaxBytes) throw new ApplicationError("INTERNAL_ERROR");
    await recordUsage(prepared, principal, kind);
    return kind === "opportunity_file"
      ? { bytes, filename: `${slug}.md`, contentType: "text/markdown" }
      : { bytes, filename: `${slug}.zip`, contentType: "application/zip" };
  }

  return {
    async specification(sessionId, opportunityId, principal) {
      return (await prepare(sessionId, opportunityId, principal)).spec;
    },
    opportunityFile: (sessionId, opportunityId, principal) =>
      exportDocument(sessionId, opportunityId, principal, "opportunity_file"),
    kiroArchive: (sessionId, opportunityId, principal) =>
      exportDocument(sessionId, opportunityId, principal, "kiro_spec"),
  };
}
