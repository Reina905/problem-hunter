import { ResearchConfigurationSchema, type ConfigurationInput } from "@problem-hunter/contracts";
import type { ApiClient, Identity } from "../../lib/api-client.ts";
import type { HintStore } from "../../lib/hint-store.ts";
import { OWNERSHIP_KEY, isOwnershipHint } from "../../lib/hint-store.ts";
import { DISCOVER_LANGUAGES } from "./languages.ts";
import { findListedRegion } from "./regions.ts";

export type DiscoverField = "region" | "audience" | "languages" | "industry";

/** Visible order of the fields. Focus goes to the first failing one in this order. */
export const FIELD_ORDER: readonly DiscoverField[] = [
  "region",
  "audience",
  "languages",
  "industry",
];

export interface DiscoverValues {
  readonly region: string;
  readonly audience: string;
  readonly industry: string;
  /** ISO 639-1 codes of the selected languages. */
  readonly languages: readonly string[];
}

/** Values the "Try an example" button fills in. The visitor still submits them. */
export const DISCOVER_EXAMPLE = {
  region: "Latin America",
  audience: "Freelance graphic designers",
  languages: ["en", "es"] as readonly string[],
  industry: "Creative services",
} as const;

/** Field_Placeholder texts, shown while a field is empty (Requirement 40.12). */
export const DISCOVER_PLACEHOLDERS: Readonly<Record<DiscoverField, string>> = {
  region: "Choose a region",
  audience: "Describe who you want to research",
  languages: "Choose one to five languages",
  industry: "Optional, for example creative services",
};

export type FieldMessages = Partial<Record<DiscoverField, string>>;

/** Fixed messages selected by the schema rule name. They never contain the entered value. */
export const RULE_MESSAGES: Readonly<Record<string, string>> = {
  too_short: "Enter at least 2 characters.",
  too_long: "That is too long. Shorten it.",
  invalid_type: "Enter a valid value.",
  forbidden_character: "Remove the control or direction-override characters.",
  invalid_language_code: "Choose languages from the list.",
  too_few_languages: "Choose at least one language.",
  too_many_languages: "Choose at most five languages.",
  unlisted_region: "Choose a region from the list.",
};

export const FALLBACK_RULE_MESSAGE = RULE_MESSAGES.invalid_type as string;
export const FORM_VALIDATION_MESSAGE = "Check the highlighted fields and try again.";
export const ACTIVE_RESEARCH_MESSAGE =
  "You already have a research in progress. Wait for it to finish before starting another.";
export const SUBMIT_ERROR_MESSAGE =
  "We could not start the research. Your entries are kept. Try again.";

export type ValidationResult =
  | { readonly ok: true; readonly configuration: ConfigurationInput }
  | {
      readonly ok: false;
      readonly messages: FieldMessages;
      readonly firstFailingField: DiscoverField;
    };

function isField(value: unknown): value is DiscoverField {
  return typeof value === "string" && (FIELD_ORDER as readonly string[]).includes(value);
}

/**
 * Validates with the Contracts_Package schema before any request is sent
 * (Requirement 8.3). Messages come from the rule name only (Requirement 8.4).
 */
export function validateDiscoverValues(values: DiscoverValues): ValidationResult {
  const industry = values.industry.trim() === "" ? undefined : values.industry;
  // Research runs by world region only: a typed value must name a listed region, and the
  // listed label is what is sent.
  const listed = findListedRegion(values.region);
  const parsed = ResearchConfigurationSchema.safeParse({
    audience: values.audience,
    region: listed?.label ?? values.region,
    ...(industry !== undefined ? { industry } : {}),
    languages: [...values.languages],
  });
  const regionMessage =
    listed === undefined && values.region.trim().length >= 2
      ? RULE_MESSAGES.unlisted_region
      : undefined;
  if (parsed.success && regionMessage === undefined) {
    // The normalized value holds only audience, region, industry (when present), and languages.
    return { ok: true, configuration: parsed.data };
  }
  const messages: FieldMessages = {};
  const issues = parsed.success ? [] : parsed.error.issues;
  for (const issue of issues) {
    const field = issue.path[0];
    if (!isField(field) || messages[field] !== undefined) continue;
    messages[field] = RULE_MESSAGES[issue.message] ?? FALLBACK_RULE_MESSAGE;
  }
  // A schema rule (too long, forbidden character) explains the region better than the list.
  if (regionMessage !== undefined && messages.region === undefined) messages.region = regionMessage;
  const first = FIELD_ORDER.find((field) => messages[field] !== undefined);
  if (first === undefined) {
    // A failure without a field (for example an unexpected shape) is attributed to Audience.
    return {
      ok: false,
      messages: { audience: FALLBACK_RULE_MESSAGE },
      firstFailingField: "audience",
    };
  }
  return { ok: false, messages, firstFailingField: first };
}

/** Language codes in list order for a set of selected codes. */
export function orderedLanguageCodes(selected: ReadonlySet<string>): string[] {
  return DISCOVER_LANGUAGES.filter((language) => selected.has(language.code)).map(
    (language) => language.code,
  );
}

export type SubmitOutcome =
  | { readonly kind: "created"; readonly sessionId: string }
  | {
      readonly kind: "failed";
      readonly message: string;
      readonly activeResearchLimit: boolean;
    };

export interface SubmitDeps {
  readonly api: Pick<ApiClient, "createResearch">;
  readonly hints: HintStore;
  readonly identity: Identity;
  readonly now: () => number;
}

/**
 * Sends one `research-create` request. An `anonymous` request answered with
 * `AUTHENTICATION_REQUIRED` (the proxy has cleared the cookie) is repeated once
 * (Requirement 8.9). On 201 the Ownership_Hint is recorded before the caller
 * navigates (Requirement 8.8).
 */
export async function submitResearch(
  configuration: ConfigurationInput,
  deps: SubmitDeps,
): Promise<SubmitOutcome> {
  let result = await deps.api.createResearch(configuration, deps.identity);
  if (
    !result.ok &&
    deps.identity === "anonymous" &&
    result.error.kind === "authentication" &&
    result.error.anonymousAccessExpired !== true
  ) {
    result = await deps.api.createResearch(configuration, deps.identity);
  }
  if (!result.ok) {
    const limit = result.error.kind === "limit_exceeded";
    return {
      kind: "failed",
      message: limit ? ACTIVE_RESEARCH_MESSAGE : SUBMIT_ERROR_MESSAGE,
      activeResearchLimit: limit,
    };
  }
  const { session, anonymousExpiresAt } = result.value;
  if (deps.identity === "user") {
    deps.hints.record({ sessionId: session.id, kind: "user", recordedAt: deps.now() });
  } else if (anonymousExpiresAt !== undefined) {
    deps.hints.record({
      sessionId: session.id,
      kind: "anonymous",
      anonymousExpiresAt,
      recordedAt: deps.now(),
    });
  }
  return { kind: "created", sessionId: session.id };
}

/**
 * The most recently recorded research the Hint_Store still knows, for the
 * active-research link (Requirement 8.10). Expired anonymous hints are skipped.
 */
export function findKnownResearchId(
  storage: Pick<Storage, "getItem"> | null,
  hints: HintStore,
): string | null {
  if (storage === null) return null;
  try {
    const raw = storage.getItem(OWNERSHIP_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const candidates = parsed.filter(isOwnershipHint).sort((a, b) => b.recordedAt - a.recordedAt);
    for (const candidate of candidates) {
      // `get` drops an expired hint, so only a live one is returned.
      if (hints.get(candidate.sessionId) !== null) return candidate.sessionId;
    }
    return null;
  } catch {
    return null;
  }
}
