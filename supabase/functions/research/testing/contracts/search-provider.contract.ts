/**
 * Port_Contract_Suite for `SearchProvider`.
 *
 * Factory interface (shared shape with the other provider suites):
 *
 *   factory(script) => SearchContractHarness | Promise<SearchContractHarness>
 *
 * - `script` tells the implementation how the NEXT `search` call must behave:
 *     { kind: "results", results }  the provider finds exactly these hits. Every `url` is an
 *                                   https URL acceptable for the `web` Source_Type, because the
 *                                   suite searches with sourceType "web". An Adapter factory turns
 *                                   them into a raw provider body, a double returns them directly.
 *     { kind: "failure", code }     the provider fails the way `code` describes.
 * - The factory is called once per case, so every harness is fresh.
 * - `harness.provider` is the implementation under test.
 * - `harness.credentials` lists every secret value the implementation was configured with.
 *   The suite asserts none appears in any error surface. Doubles may pass `[]`.
 * - `harness.outboundCallCount` is optional. When present, the suite asserts that rejected
 *   requests made no outbound call.
 *
 * Invalid provider payloads are scripted as `{ kind: "failure", code: "INVALID_RESPONSE" }`.
 *
 * The suite uses only the port, so it runs unchanged against the in-memory double
 * and against the Tavily search Adapter driven by the Fake_HTTP_Client.
 * It is not a test file: a `*.test.ts` file (task 9.5) invokes it.
 */
import { describe, expect, it } from "vitest";
import {
  SearchResultSchema,
  type SearchProvider,
  type SearchRequest,
} from "../../application/ports/search-provider.ts";
import { ProviderError, type ProviderErrorCode } from "../../application/provider-error.ts";

export interface ScriptedSearchHit {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
}

export type SearchContractScript =
  | { readonly kind: "results"; readonly results: readonly ScriptedSearchHit[] }
  | { readonly kind: "failure"; readonly code: ProviderErrorCode };

export interface SearchContractHarness {
  readonly provider: SearchProvider;
  readonly credentials: readonly string[];
  readonly outboundCallCount?: () => number;
}

export type SearchContractFactory = (
  script: SearchContractScript,
) => SearchContractHarness | Promise<SearchContractHarness>;

export interface SearchContractOptions {
  /** Failure codes the implementation can script. INVALID_REQUEST is covered by input validation. */
  readonly failureCodes?: readonly ProviderErrorCode[];
}

const DEFAULT_FAILURE_CODES: readonly ProviderErrorCode[] = [
  "AUTHENTICATION_FAILED",
  "RATE_LIMITED",
  "QUOTA_EXCEEDED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "UNAVAILABLE",
  "RESPONSE_TOO_LARGE",
  "INVALID_RESPONSE",
];

const RETRYABLE_CODES: ReadonlySet<ProviderErrorCode> = new Set([
  "RATE_LIMITED",
  "TIMEOUT",
  "NETWORK_ERROR",
  "UNAVAILABLE",
]);

const hits: readonly ScriptedSearchHit[] = [
  {
    url: "https://example.com/articles/late-invoices",
    title: "Why freelancers get paid late",
    snippet: "Many freelancers report waiting weeks for invoice payment.",
  },
  {
    url: "https://example.org/forum/thread-42",
    title: "Chasing clients for payment",
    snippet: "A thread about reminders and late fees.",
  },
];

const validRequest: SearchRequest = {
  query: "freelancer late invoices",
  sourceType: "web",
  maxResults: 10,
  searchDepth: "basic",
};

function errorSurfaces(error: ProviderError): string[] {
  return [error.message, String(error), error.stack ?? "", JSON.stringify(error)];
}

async function capture(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

export function runSearchProviderContractSuite(
  factory: SearchContractFactory,
  options: SearchContractOptions = {},
): void {
  const failureCodes = options.failureCodes ?? DEFAULT_FAILURE_CODES;

  describe("SearchProvider contract", () => {
    describe("input validation", () => {
      // Cast: these inputs are deliberately outside the SearchRequest type, as untrusted callers could send them.
      const invalidRequests: ReadonlyArray<readonly [string, unknown]> = [
        ["empty query", { ...validRequest, query: "" }],
        ["whitespace-only query", { ...validRequest, query: "   " }],
        ["query over 400 characters", { ...validRequest, query: "q".repeat(401) }],
        ["zero max results", { ...validRequest, maxResults: 0 }],
        ["max results above 20", { ...validRequest, maxResults: 21 }],
        ["official_statistics source type", { ...validRequest, sourceType: "official_statistics" }],
        ["unknown source type", { ...validRequest, sourceType: "darkweb" }],
        ["lowercase country code", { ...validRequest, countryCode: "cl" }],
        ["three-letter country code", { ...validRequest, countryCode: "CHL" }],
        ["unknown extra field", { ...validRequest, includeDomains: ["evil.example"] }],
      ];

      for (const [label, request] of invalidRequests) {
        it(`rejects ${label} with INVALID_REQUEST and makes no outbound call`, async () => {
          const harness = await factory({ kind: "results", results: hits });
          const error = await capture(harness.provider.search(request as SearchRequest));
          expect(error).toBeInstanceOf(ProviderError);
          expect((error as ProviderError).code).toBe("INVALID_REQUEST");
          expect((error as ProviderError).retryable).toBe(false);
          if (harness.outboundCallCount) expect(harness.outboundCallCount()).toBe(0);
        });
      }
    });

    describe("normalized output", () => {
      it("returns results that satisfy SearchResultSchema, in the requested Source_Type", async () => {
        const harness = await factory({ kind: "results", results: hits });
        const results = await harness.provider.search(validRequest);
        expect(results).toHaveLength(hits.length);
        for (const [index, result] of results.entries()) {
          expect(SearchResultSchema.safeParse(result).success).toBe(true);
          expect(result.provider).toBe("tavily");
          expect(result.sourceType).toBe("web");
          expect(result.url).toBe(hits[index]?.url);
          expect(result.host).toBe(new URL(result.url).hostname);
        }
      });

      it("returns an empty list when there are no results", async () => {
        const harness = await factory({ kind: "results", results: [] });
        expect(await harness.provider.search(validRequest)).toEqual([]);
      });

      it("never returns more results than maxResults", async () => {
        const harness = await factory({ kind: "results", results: hits });
        const results = await harness.provider.search({ ...validRequest, maxResults: 1 });
        expect(results.length).toBeLessThanOrEqual(1);
      });

      it("applies the defaults when optional fields are omitted", async () => {
        const harness = await factory({ kind: "results", results: hits });
        const results = await harness.provider.search({
          query: validRequest.query,
          sourceType: "web",
        } as SearchRequest);
        expect(results).toHaveLength(hits.length);
      });
    });

    describe("error normalization", () => {
      for (const code of failureCodes) {
        it(`normalizes a ${code} failure to ProviderError without credentials`, async () => {
          const harness = await factory({ kind: "failure", code });
          const error = await capture(harness.provider.search(validRequest));
          expect(error).toBeInstanceOf(ProviderError);
          const providerError = error as ProviderError;
          expect(providerError.code).toBe(code);
          expect(providerError.provider).toBe("tavily");
          expect(providerError.operation.length).toBeGreaterThan(0);
          expect(providerError.retryable).toBe(RETRYABLE_CODES.has(code));
          for (const credential of harness.credentials) {
            expect(credential.length).toBeGreaterThan(0);
            for (const surface of errorSurfaces(providerError)) {
              expect(surface).not.toContain(credential);
            }
          }
        });
      }
    });
  });
}
