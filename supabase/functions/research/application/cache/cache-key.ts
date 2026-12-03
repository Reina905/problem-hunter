import type { SEARCHABLE_SOURCE_TYPES } from "../ports/search-provider.ts";

type SearchableSourceType = (typeof SEARCHABLE_SOURCE_TYPES)[number];

/** Minimal local typing of the Web Crypto / TextEncoder globals (tsconfig.core has no DOM lib). */
interface DigestRuntime {
  readonly crypto: {
    readonly subtle: {
      digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer>;
    };
  };
  readonly TextEncoder: new () => { encode(text: string): Uint8Array };
}

async function sha256Hex(text: string): Promise<string> {
  const runtime = globalThis as unknown as DigestRuntime;
  const digest = await runtime.crypto.subtle.digest(
    "SHA-256",
    new runtime.TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Recursively sorts object keys so equal parameter sets serialize identically (Requirement 15.5). */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const member = (value as Record<string, unknown>)[key];
      if (member !== undefined) sorted[key] = sortKeys(member);
    }
    return sorted;
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

export interface SearchCacheKeyInput {
  readonly query: string;
  readonly region: string;
  readonly languages: readonly string[];
  readonly searchDepth: "basic" | "advanced";
  /** null for the Economic_Data_Facade, which has no searchable Source_Type (INT-8). */
  readonly sourceType: SearchableSourceType | null;
  readonly maxResults: number;
  readonly countryCode?: string;
  readonly provider: string;
  readonly providerConfigVersion: string;
}

/** Cache_Key of a search: normalized query (NFC, trimmed, whitespace collapsed, lowercased) and sorted languages. */
export function buildSearchCacheKey(input: SearchCacheKeyInput): Promise<string> {
  const query = input.query.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
  return sha256Hex(
    canonicalJson({
      query,
      region: input.region,
      languages: [...input.languages].sort(),
      searchDepth: input.searchDepth,
      sourceType: input.sourceType,
      maxResults: input.maxResults,
      countryCode: input.countryCode ?? null,
      provider: input.provider,
      providerConfigVersion: input.providerConfigVersion,
    }),
  );
}

/**
 * Cache_Key of an extraction: canonical URL and provider. The content hash is not key
 * material; it is stored and compared on each new extraction to detect changes (Requirement 15.3).
 */
export function buildExtractionCacheKey(canonicalUrl: string, provider: string): Promise<string> {
  return sha256Hex(canonicalJson({ canonicalUrl, provider }));
}

export interface AnalysisCacheKeyInput {
  /** SHA-256 of the canonical JSON of system instruction, untrusted content parts, and generation parameters. */
  readonly contentHash: string;
  readonly agentType: string;
  readonly promptVersion: string;
  readonly model: string;
  readonly analysisParameters: Readonly<Record<string, unknown>>;
  readonly outputSchemaVersion: string;
  /** research_session_id (Decision D9): AI analyses are never shared between sessions. */
  readonly scopeId: string;
}

export function buildAnalysisCacheKey(input: AnalysisCacheKeyInput): Promise<string> {
  return sha256Hex(
    canonicalJson({
      contentHash: input.contentHash,
      agentType: input.agentType,
      promptVersion: input.promptVersion,
      model: input.model,
      analysisParameters: input.analysisParameters,
      outputSchemaVersion: input.outputSchemaVersion,
      scopeId: input.scopeId,
    }),
  );
}

/**
 * SHA-256 of the canonical JSON of an analysis input (trusted instruction, untrusted
 * content parts, generation parameters). Only the digest enters a Cache_Key.
 */
export function buildAnalysisContentHash(input: {
  readonly systemInstruction: string;
  readonly untrustedContent: readonly string[];
  readonly generationParameters: Readonly<Record<string, unknown>>;
}): Promise<string> {
  return sha256Hex(canonicalJson(input));
}

export interface EconomicDataCacheKeyInput {
  readonly indicatorCode: string;
  readonly codes: readonly string[];
  readonly startYear: number;
  readonly endYear: number;
  readonly providerConfigVersion: string;
}

/** Cache_Key of a World Bank indicator request (INT-8, Decision D19): no Source_Type component. */
export function buildEconomicDataCacheKey(input: EconomicDataCacheKeyInput): Promise<string> {
  return sha256Hex(
    canonicalJson({
      indicatorCode: input.indicatorCode,
      codes: [...input.codes].sort(),
      startYear: input.startYear,
      endYear: input.endYear,
      provider: "world_bank",
      providerConfigVersion: input.providerConfigVersion,
    }),
  );
}
