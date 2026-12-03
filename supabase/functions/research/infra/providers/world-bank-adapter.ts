import { z } from "zod";
import { ProviderError } from "../../application/provider-error.ts";
import {
  type EconomicDataProvider,
  type IndicatorObservation,
  IndicatorRequestSchema,
} from "../../application/ports/economic-data-provider.ts";
import type { createGuardedHttpClient } from "./http-client.ts";
import { classifyHttpFailure } from "./http-status-classifier.ts";

type GuardedClient = ReturnType<typeof createGuardedHttpClient>;

const PROVIDER = "world-bank" as const;
const OPERATION = "getIndicator";
const BASE_URL = "https://api.worldbank.org/v2";

/** World Bank reports invalid parameters as HTTP 200 with `[{ message: [...] }]`. */
const WorldBankErrorShapeSchema = z.tuple([z.object({ message: z.unknown() }).passthrough()]);

const WorldBankRowSchema = z
  .object({
    indicator: z.object({ id: z.string(), value: z.string().min(1) }).passthrough(),
    country: z.object({ value: z.string().min(1) }).passthrough(),
    countryiso3code: z.string().regex(/^[A-Z]{2,3}$/),
    date: z.string().regex(/^\d{4}$/),
    value: z.number().nullable(),
  })
  .passthrough();

const WorldBankSuccessResponseSchema = z.tuple([
  z
    .object({
      page: z.number().int(),
      pages: z.number().int(),
      per_page: z.union([z.number(), z.string()]),
      total: z.number().int(),
    })
    .passthrough(),
  // The API returns null data when nothing matches.
  z.array(WorldBankRowSchema).nullable(),
]);

export function makeWorldBankAdapter(
  guardedClient: GuardedClient,
  now: () => Date = () => new Date(),
): EconomicDataProvider {
  return {
    async getIndicator(request): Promise<IndicatorObservation[]> {
      const parsedRequest = IndicatorRequestSchema.safeParse(request);
      if (!parsedRequest.success) {
        throw new ProviderError({
          code: "INVALID_REQUEST",
          provider: PROVIDER,
          operation: OPERATION,
        });
      }
      const { indicatorCode, codes, startYear, endYear } = parsedRequest.data;
      const perPage = Math.max(50, codes.length * (endYear - startYear + 1) + 10);
      const url =
        `${BASE_URL}/country/${codes.join(";")}/indicator/${indicatorCode}` +
        `?format=json&date=${startYear}:${endYear}&per_page=${perPage}`;

      const result = await guardedClient.requestJson(url, { method: "GET" }, PROVIDER, OPERATION);

      if (result.status < 200 || result.status >= 300) {
        const failure = classifyHttpFailure(result.status, result.headers);
        throw new ProviderError({ ...failure, provider: PROVIDER, operation: OPERATION });
      }

      if (WorldBankErrorShapeSchema.safeParse(result.json).success) {
        throw new ProviderError({
          code: "INVALID_REQUEST",
          provider: PROVIDER,
          operation: OPERATION,
        });
      }

      const parsed = WorldBankSuccessResponseSchema.safeParse(result.json);
      if (!parsed.success) {
        throw new ProviderError({
          code: "INVALID_RESPONSE",
          provider: PROVIDER,
          operation: OPERATION,
          cause: parsed.error,
        });
      }
      const [metadata, rows] = parsed.data;
      if (metadata.pages > 1) {
        throw new ProviderError({
          code: "RESPONSE_TOO_LARGE",
          provider: PROVIDER,
          operation: OPERATION,
        });
      }

      const retrievedAt = now().toISOString();
      const sourceUrl = `https://data.worldbank.org/indicator/${indicatorCode}`;
      return (rows ?? []).map((row) => ({
        indicatorCode,
        indicatorName: row.indicator.value,
        code: row.countryiso3code,
        name: row.country.value,
        year: Number(row.date),
        // A missing observation stays null; it is never replaced by 0.
        value: row.value,
        sourceType: "official_statistics" as const,
        sourceUrl,
        retrievedAt,
      }));
    },
  };
}
