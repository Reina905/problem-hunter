import { describe, expect, it } from "vitest";
import type {
  ExportKind,
  ExportLimiter,
  ExportUsageRequest,
} from "../../application/ports/export-limiter.ts";
import type { Owner } from "../../domain/owner.ts";

// Feature: application, Property 6: The Export_Limiter counts distinct operations, repeats for free, and stays atomic
// **Validates: Requirements 24.9, 27.2, 27.5, 27.6, 27.9**

/** Builds a fresh, empty limiter. The Supabase run supplies its own factory. */
export type ExportLimiterFactory = () => ExportLimiter | Promise<ExportLimiter>;

const PERIOD = new Date("2030-01-01T00:00:00.000Z");
const NEXT_PERIOD = new Date("2030-01-02T00:00:00.000Z");
const LIMIT = 3;

const userOwner = (userId: string): Owner => ({ kind: "user", userId });
const anonymousOwner = (anonymousSessionId: string): Owner => ({
  kind: "anonymous",
  anonymousSessionId,
});

const SESSION = "00000000-0000-4000-8000-0000000000a1";

function opportunityId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function request(
  owner: Owner,
  n: number,
  overrides: Partial<ExportUsageRequest> = {},
  kind: ExportKind = "kiro_spec",
): ExportUsageRequest {
  return {
    owner,
    periodStart: PERIOD,
    sessionId: SESSION,
    opportunityId: opportunityId(n),
    kind,
    limit: LIMIT,
    ...overrides,
  };
}

export function runExportLimiterContractSuite(createImplementation: ExportLimiterFactory): void {
  describe("ExportLimiter contract", () => {
    const owner = userOwner("00000000-0000-4000-8000-0000000000b1");

    it("allows the first record as a new operation and counts it", async () => {
      const limiter = await createImplementation();
      expect(await limiter.record(request(owner, 1))).toEqual({
        decision: "allowed",
        repeat: false,
        count: 1,
        limit: LIMIT,
      });
    });

    it("allows the same combination again as a repeat without changing the count", async () => {
      const limiter = await createImplementation();
      await limiter.record(request(owner, 1));
      expect(await limiter.record(request(owner, 1))).toEqual({
        decision: "allowed",
        repeat: true,
        count: 1,
        limit: LIMIT,
      });
    });

    it("counts a different kind of the same opportunity as a new operation", async () => {
      const limiter = await createImplementation();
      await limiter.record(request(owner, 1, {}, "kiro_spec"));
      const decision = await limiter.record(request(owner, 1, {}, "opportunity_file"));
      expect(decision).toMatchObject({ decision: "allowed", repeat: false, count: 2 });
    });

    it("allows a repeat at the limit and denies a new combination without recording it", async () => {
      const limiter = await createImplementation();
      for (let n = 1; n <= LIMIT; n++) await limiter.record(request(owner, n));

      expect(await limiter.record(request(owner, 1))).toEqual({
        decision: "allowed",
        repeat: true,
        count: LIMIT,
        limit: LIMIT,
      });
      expect(await limiter.record(request(owner, LIMIT + 1))).toEqual({
        decision: "denied",
        count: LIMIT,
        limit: LIMIT,
      });
      // The denied combination left nothing behind: it is denied again, not a repeat.
      expect(await limiter.record(request(owner, LIMIT + 1))).toMatchObject({
        decision: "denied",
        count: LIMIT,
      });
    });

    it("keeps counts independent per owner, including users and anonymous sessions", async () => {
      const limiter = await createImplementation();
      const other = userOwner("00000000-0000-4000-8000-0000000000b2");
      const anonymous = anonymousOwner("00000000-0000-4000-8000-0000000000c1");
      for (let n = 1; n <= LIMIT; n++) await limiter.record(request(owner, n));

      expect(await limiter.record(request(other, 1))).toMatchObject({
        decision: "allowed",
        repeat: false,
        count: 1,
      });
      expect(await limiter.record(request(anonymous, 1))).toMatchObject({
        decision: "allowed",
        repeat: false,
        count: 1,
      });
    });

    it("starts a new count in a new period", async () => {
      const limiter = await createImplementation();
      for (let n = 1; n <= LIMIT; n++) await limiter.record(request(owner, n));
      expect(await limiter.record(request(owner, 9, { periodStart: NEXT_PERIOD }))).toMatchObject({
        decision: "allowed",
        repeat: false,
        count: 1,
      });
      // The first period is unaffected.
      expect(await limiter.record(request(owner, 9))).toMatchObject({ decision: "denied" });
    });

    it.each([
      { attempts: 8, limit: 3 },
      { attempts: 20, limit: 1 },
      { attempts: 5, limit: 4 },
    ])(
      "allows exactly $limit of $attempts concurrent distinct combinations",
      async ({ attempts, limit }) => {
        const limiter = await createImplementation();
        const results = await Promise.all(
          Array.from({ length: attempts }, (_, i) =>
            limiter.record(request(owner, i + 1, { limit })),
          ),
        );
        expect(results.filter((r) => r.decision === "allowed")).toHaveLength(limit);
        expect(results.filter((r) => r.decision === "denied")).toHaveLength(attempts - limit);
        // The stored count equals the limit: one more new combination is denied.
        expect(await limiter.record(request(owner, attempts + 1, { limit }))).toMatchObject({
          decision: "denied",
          count: limit,
        });
      },
    );
  });
}
