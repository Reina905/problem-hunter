import { describe, expect, it } from "vitest";
import {
  PROVIDER_ERROR_CODES,
  ProviderError,
  type ProviderErrorCode,
} from "../../application/provider-error.ts";
import {
  IndicatorObservationSchema,
  type EconomicDataProvider,
  type IndicatorRequest,
} from "../../application/ports/economic-data-provider.ts";

/** What the provider under test is scripted to do on its next call. */
export type EconomicDataContractScript =
  { readonly kind: "success" } | { readonly kind: "failure"; readonly code: ProviderErrorCode };

export interface EconomicDataContractSubject {
  readonly provider: EconomicDataProvider;
  /** Credential values that must never appear in any error. Empty values are ignored. */
  readonly credentials: readonly string[];
  /** Optional. When present, the suite asserts that rejected requests made no outbound call. */
  readonly outboundCallCount?: () => number;
}

export type EconomicDataProviderFactory = (
  script: EconomicDataContractScript,
) => EconomicDataContractSubject | Promise<EconomicDataContractSubject>;

export interface EconomicDataContractOptions {
  /** Failure codes the implementation can script. Defaults to every code except UNSAFE_URL. */
  readonly failureCodes?: readonly ProviderErrorCode[];
}

/** A valid request; a scripted success must answer this request. */
export const CONTRACT_INDICATOR_REQUEST: IndicatorRequest = {
  indicatorCode: "NY.GDP.PCAP.CD",
  codes: ["BR"],
  startYear: 2022,
  endYear: 2023,
};

const INVALID_REQUESTS: readonly (readonly [string, unknown])[] = [
  ["indicator outside the allow-list", { ...CONTRACT_INDICATOR_REQUEST, indicatorCode: "XX.YY" }],
  ["no country codes", { ...CONTRACT_INDICATOR_REQUEST, codes: [] }],
  [
    "eleven country codes",
    { ...CONTRACT_INDICATOR_REQUEST, codes: Array.from({ length: 11 }, () => "BR") },
  ],
  ["a country code with a digit", { ...CONTRACT_INDICATOR_REQUEST, codes: ["B2"] }],
  ["a lowercase country code", { ...CONTRACT_INDICATOR_REQUEST, codes: ["br"] }],
  ["a path-altering country code", { ...CONTRACT_INDICATOR_REQUEST, codes: ["BR/../x"] }],
  ["a start year before 1960", { ...CONTRACT_INDICATOR_REQUEST, startYear: 1959 }],
  ["an end year before the start year", { ...CONTRACT_INDICATOR_REQUEST, endYear: 2021 }],
  ["a span over twenty years", { ...CONTRACT_INDICATOR_REQUEST, startYear: 2000, endYear: 2021 }],
  ["an unexpected field", { ...CONTRACT_INDICATOR_REQUEST, extra: true }],
];

const DEFAULT_FAILURE_CODES: readonly ProviderErrorCode[] = PROVIDER_ERROR_CODES.filter(
  (code) => code !== "UNSAFE_URL",
);

async function captureError(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to fail");
}

/** Contract suite for any `EconomicDataProvider` implementation. */
export function runEconomicDataProviderContractSuite(
  createSubject: EconomicDataProviderFactory,
  options: EconomicDataContractOptions = {},
): void {
  const failureCodes = options.failureCodes ?? DEFAULT_FAILURE_CODES;
  describe("EconomicDataProvider contract", () => {
    it.each(INVALID_REQUESTS)("rejects %s with INVALID_REQUEST", async (_label, request) => {
      const { provider, outboundCallCount } = await createSubject({ kind: "success" });
      const error = await captureError(() => provider.getIndicator(request as IndicatorRequest));
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).code).toBe("INVALID_REQUEST");
      if (outboundCallCount) expect(outboundCallCount()).toBe(0);
    });

    it("returns observations that satisfy the port schema", async () => {
      const { provider } = await createSubject({ kind: "success" });
      const observations = await provider.getIndicator(CONTRACT_INDICATOR_REQUEST);
      expect(observations.length).toBeGreaterThan(0);
      for (const observation of observations) {
        expect(IndicatorObservationSchema.safeParse(observation).success).toBe(true);
        expect(observation.indicatorCode).toBe(CONTRACT_INDICATOR_REQUEST.indicatorCode);
        expect(observation.sourceType).toBe("official_statistics");
      }
    });

    it.each(failureCodes)("normalizes a %s failure to ProviderError", async (code) => {
      const { provider } = await createSubject({ kind: "failure", code });
      const error = await captureError(() => provider.getIndicator(CONTRACT_INDICATOR_REQUEST));
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).code).toBe(code);
      expect((error as ProviderError).provider).toBe("world-bank");
    });

    it.each(failureCodes)("exposes no credential in a %s error", async (code) => {
      const { provider, credentials } = await createSubject({ kind: "failure", code });
      const error = await captureError(() => provider.getIndicator(CONTRACT_INDICATOR_REQUEST));
      const visible = [
        (error as Error).message,
        JSON.stringify(error),
        String((error as Error).stack ?? ""),
      ].join("\n");
      for (const credential of credentials.filter((value) => value.length > 0)) {
        expect(visible).not.toContain(credential);
      }
    });
  });
}
