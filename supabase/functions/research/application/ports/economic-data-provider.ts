import { z } from "zod";

export const INDICATOR_CODES = ["NY.GDP.PCAP.CD", "IT.NET.USER.ZS", "SL.EMP.SELF.ZS"] as const;
export const IndicatorCodeSchema = z.enum(INDICATOR_CODES);
export type IndicatorCode = z.infer<typeof IndicatorCodeSchema>;

export const IndicatorRequestSchema = z
  .object({
    indicatorCode: IndicatorCodeSchema,
    // Letters only, so a code cannot alter the request path (Req 12.2).
    codes: z
      .array(z.string().regex(/^[A-Z]{2,3}$/))
      .min(1)
      .max(10),
    startYear: z.number().int().min(1960),
    endYear: z.number().int(),
  })
  .strict()
  .refine(
    (value) =>
      value.endYear >= value.startYear &&
      // At most 21 calendar years: 10 codes x 21 years = 210 rows.
      value.endYear - value.startYear <= 20 &&
      value.endYear <= new Date().getFullYear(),
    { message: "endYear must be within 20 years of startYear and not in the future" },
  );
export type IndicatorRequest = z.infer<typeof IndicatorRequestSchema>;

export const IndicatorObservationSchema = z
  .object({
    indicatorCode: IndicatorCodeSchema,
    indicatorName: z.string().min(1),
    code: z.string().regex(/^[A-Z]{2,3}$/),
    name: z.string().min(1),
    year: z.number().int(),
    value: z.number().nullable(),
    sourceType: z.literal("official_statistics"),
    sourceUrl: z.string().url(),
    retrievedAt: z.string().datetime(),
  })
  .strict();
export type IndicatorObservation = z.infer<typeof IndicatorObservationSchema>;

export interface EconomicDataProvider {
  getIndicator(request: IndicatorRequest): Promise<IndicatorObservation[]>;
}
