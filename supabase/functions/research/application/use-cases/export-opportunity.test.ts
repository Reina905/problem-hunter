import { describe, expect, it } from "vitest";
import { FixedClock } from "../../testing/fixed-clock.ts";
import {
  ABSENT_ID,
  OPPORTUNITY_ID,
  SESSION_ID,
  completedSessionView,
  opportunityDetailRows,
  traceBundle,
} from "../../testing/fixtures/export-fixtures.ts";
import { InMemoryExportLimiter } from "../../testing/in-memory-export-limiter.ts";
import type { Principal } from "../../domain/principal.ts";
import type { ApplicationSettings } from "../application-settings.ts";
import { ApplicationError } from "../errors.ts";
import type {
  ExportLimiter,
  ExportUsageDecision,
  ExportUsageRequest,
} from "../ports/export-limiter.ts";
import type { TraceBundle } from "../ports/results-reader.ts";
import { ExportLimitExceededError, makeExportOpportunity } from "./export-opportunity.ts";

const SETTINGS: ApplicationSettings = {
  exportLimitAnonymous: 2,
  exportLimitUser: 5,
  exportPeriodSeconds: 3600,
  exportMaxBytes: 1_000_000,
  libraryPageSizeMax: 50,
};
const USER: Principal = { kind: "user", userId: "user-1" };

/** Counts a limiter call and delegates to the in-memory double. */
class CountingLimiter implements ExportLimiter {
  readonly inner = new InMemoryExportLimiter();
  calls = 0;
  record(request: ExportUsageRequest): Promise<ExportUsageDecision> {
    this.calls += 1;
    return this.inner.record(request);
  }
}

interface Options {
  readonly status?: "completed" | "pain_discovery";
  readonly trace?: TraceBundle | null;
  readonly settings?: Partial<ApplicationSettings>;
  readonly limiter?: ExportLimiter;
}

function setup(options: Options = {}) {
  const counts = { status: 0, detail: 0, trace: 0, owner: 0 };
  const limiter = options.limiter ?? new CountingLimiter();
  const trace = options.trace === undefined ? traceBundle : options.trace;
  const exporter = makeExportOpportunity({
    async getResearchStatus(sessionId) {
      counts.status += 1;
      if (sessionId !== SESSION_ID) throw new ApplicationError("NOT_FOUND");
      return { ...completedSessionView, status: options.status ?? "completed" };
    },
    async resolveOwner(principal) {
      counts.owner += 1;
      if (principal.kind !== "user") throw new ApplicationError("FORBIDDEN");
      return { kind: "user", userId: principal.userId };
    },
    reader: {
      async opportunityDetail(sessionId, opportunityId) {
        counts.detail += 1;
        return sessionId === SESSION_ID && opportunityId === OPPORTUNITY_ID
          ? opportunityDetailRows
          : null;
      },
      async traceBundle(sessionId, opportunityId) {
        counts.trace += 1;
        return sessionId === SESSION_ID && opportunityId === OPPORTUNITY_ID ? trace : null;
      },
    },
    limiter,
    clock: new FixedClock(),
    settings: { ...SETTINGS, ...options.settings },
  });
  return { exporter, counts, limiter };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApplicationError) return error.code;
    return `other:${String(error)}`;
  }
  return "none";
}

/** A limiter that records nothing: used to read how many times it is called. */
const countOf = (limiter: ExportLimiter): number => (limiter as CountingLimiter).calls;

describe("makeExportOpportunity", () => {
  it("answers a missing session and a missing, foreign, or other-session Opportunity with NOT_FOUND", async () => {
    const { exporter, counts, limiter } = setup();
    expect(await codeOf(exporter.opportunityFile(ABSENT_ID, OPPORTUNITY_ID, USER))).toBe(
      "NOT_FOUND",
    );
    expect(await codeOf(exporter.kiroArchive(SESSION_ID, ABSENT_ID, USER))).toBe("NOT_FOUND");
    expect(await codeOf(exporter.specification(SESSION_ID, ABSENT_ID, USER))).toBe("NOT_FOUND");
    expect(counts.trace).toBe(0);
    expect(countOf(limiter)).toBe(0);
  });

  it("refuses a session that is not completed and records no usage", async () => {
    const { exporter, counts, limiter } = setup({ status: "pain_discovery" });
    expect(await codeOf(exporter.opportunityFile(SESSION_ID, OPPORTUNITY_ID, USER))).toBe(
      "RESEARCH_NOT_COMPLETE",
    );
    expect(counts.detail).toBe(0);
    expect(countOf(limiter)).toBe(0);
  });

  it("fails with INTERNAL_ERROR and records no usage when the trace is inconsistent", async () => {
    const { exporter, limiter } = setup({
      trace: { ...traceBundle, claims: traceBundle.claims.slice(1) },
    });
    expect(await codeOf(exporter.kiroArchive(SESSION_ID, OPPORTUNITY_ID, USER))).toBe(
      "INTERNAL_ERROR",
    );
    expect(await codeOf(exporter.specification(SESSION_ID, OPPORTUNITY_ID, USER))).toBe(
      "INTERNAL_ERROR",
    );
    expect(countOf(limiter)).toBe(0);
  });

  it("fails with INTERNAL_ERROR when the trace is missing", async () => {
    const { exporter, limiter } = setup({ trace: null });
    expect(await codeOf(exporter.opportunityFile(SESSION_ID, OPPORTUNITY_ID, USER))).toBe(
      "INTERNAL_ERROR",
    );
    expect(countOf(limiter)).toBe(0);
  });

  it("fails with INTERNAL_ERROR and records no usage when the output exceeds the size limit", async () => {
    const { exporter, limiter } = setup({ settings: { exportMaxBytes: 100 } });
    expect(await codeOf(exporter.opportunityFile(SESSION_ID, OPPORTUNITY_ID, USER))).toBe(
      "INTERNAL_ERROR",
    );
    expect(await codeOf(exporter.kiroArchive(SESSION_ID, OPPORTUNITY_ID, USER))).toBe(
      "INTERNAL_ERROR",
    );
    expect(countOf(limiter)).toBe(0);
  });

  it("turns a limiter exception into INTERNAL_ERROR with no document and no detail", async () => {
    const limiter: ExportLimiter = {
      async record() {
        throw new Error("connection string postgres://secret");
      },
    };
    const { exporter } = setup({ limiter });
    let caught: unknown;
    try {
      await exporter.opportunityFile(SESSION_ID, OPPORTUNITY_ID, USER);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApplicationError);
    expect((caught as ApplicationError).code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(caught)).not.toContain("secret");
    expect((caught as ApplicationError).cause).toBeUndefined();
  });

  it("throws ExportLimitExceededError with the seconds left in the period on denial", async () => {
    const { exporter } = setup({ settings: { exportLimitUser: 1 } });
    await exporter.opportunityFile(SESSION_ID, OPPORTUNITY_ID, USER);
    let caught: unknown;
    try {
      await exporter.kiroArchive(SESSION_ID, OPPORTUNITY_ID, USER);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExportLimitExceededError);
    // FixedClock starts on a period boundary, so the full period remains.
    expect((caught as ExportLimitExceededError).retryAfterSeconds).toBe(3600);
  });

  it("returns the specification as json without recording usage", async () => {
    const { exporter, limiter, counts } = setup();
    const spec = await exporter.specification(SESSION_ID, OPPORTUNITY_ID, USER);
    expect(spec.opportunityId).toBe(OPPORTUNITY_ID);
    expect(countOf(limiter)).toBe(0);
    expect(counts.owner).toBe(0);
  });

  it("returns a markdown file and a zip archive with slug file names", async () => {
    const { exporter } = setup();
    const file = await exporter.opportunityFile(SESSION_ID, OPPORTUNITY_ID, USER);
    expect(file.filename).toBe("invoice-reminders-for-freelance-designers.md");
    expect(file.contentType).toBe("text/markdown");
    const archive = await exporter.kiroArchive(SESSION_ID, OPPORTUNITY_ID, USER);
    expect(archive.filename).toBe("invoice-reminders-for-freelance-designers.zip");
    expect(archive.contentType).toBe("application/zip");
    // Local file header signature "PK\x03\x04".
    expect([...archive.bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it("repeats byte-identically and counts once", async () => {
    const { exporter, limiter } = setup({ settings: { exportLimitUser: 1 } });
    const first = await exporter.kiroArchive(SESSION_ID, OPPORTUNITY_ID, USER);
    const second = await exporter.kiroArchive(SESSION_ID, OPPORTUNITY_ID, USER);
    expect(second.bytes).toEqual(first.bytes);
    expect(countOf(limiter)).toBe(2);
  });

  it("uses a bounded number of database calls per request", async () => {
    const { exporter, counts, limiter } = setup();
    await exporter.opportunityFile(SESSION_ID, OPPORTUNITY_ID, USER);
    expect(counts).toEqual({ status: 1, detail: 1, trace: 1, owner: 1 });
    expect(countOf(limiter)).toBe(1);
  });
});
