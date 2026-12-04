import type { CompetitorView, MarketAnalysisView } from "@problem-hunter/contracts";

export const PRICE_UNAVAILABLE_TEXT = "Price not available";
export const INDICATOR_UNAVAILABLE_TEXT = "Unavailable";
export const NO_MARKET_CONTEXT_TEXT = "No economic context was collected";

export type PricingDisplay =
  | { readonly kind: "unavailable"; readonly text: typeof PRICE_UNAVAILABLE_TEXT }
  | { readonly kind: "documented"; readonly text: string };

/**
 * `unavailable` never shows an empty value, a zero, or a placeholder price
 * (Requirement 16.3). A documented status without price text is treated as
 * unavailable rather than shown empty.
 */
export function pricingDisplay(
  competitor: Pick<CompetitorView, "pricingStatus" | "pricing">,
): PricingDisplay {
  if (competitor.pricingStatus === "documented" && competitor.pricing !== null) {
    const text = competitor.pricing.trim();
    if (text !== "") return { kind: "documented", text };
  }
  return { kind: "unavailable", text: PRICE_UNAVAILABLE_TEXT };
}

/** A null value is "Unavailable", never zero or an estimate (Requirement 16.6). */
export function indicatorValueText(value: number | null): string {
  return value === null ? INDICATOR_UNAVAILABLE_TEXT : String(value);
}

export function indicatorYearText(year: number | null): string {
  return year === null ? INDICATOR_UNAVAILABLE_TEXT : String(year);
}

export const COVERAGE_LABELS = {
  none: "No coverage of the problem",
  partial: "Partial coverage of the problem",
  full: "Full coverage of the problem",
} as const;

export const COMPETITOR_TYPE_LABELS = {
  direct: "Direct competitor",
  indirect: "Indirect competitor",
} as const;

/** Nothing to show: no analysis for any Pain_Point and no Market_Context. */
export function isMarketEmpty(data: MarketAnalysisView): boolean {
  return data.analyses.length === 0 && data.marketContext === null;
}
