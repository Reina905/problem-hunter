import { z } from "zod";

/**
 * Failure messages are rule names only. Zod issues carry a `path` and these
 * rule names, and never echo the rejected value (Requirement 3.8).
 */
const RULE = {
  invalidType: "invalid_type",
  forbiddenCharacter: "forbidden_character",
  tooShort: "too_short",
  tooLong: "too_long",
  invalidLanguageCode: "invalid_language_code",
  tooFewLanguages: "too_few_languages",
  tooManyLanguages: "too_many_languages",
  unrecognizedKeys: "unrecognized_keys",
} as const;

/**
 * Control characters other than ordinary whitespace (tab, LF, VT, FF, CR),
 * and bidirectional override (U+202A-U+202E) and isolate (U+2066-U+2069)
 * characters.
 */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARACTERS = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u;

const ISO_639_1_SHAPE = /^[a-z]{2}$/;

const rawText = z
  .string({ error: RULE.invalidType })
  .refine((value) => !FORBIDDEN_CHARACTERS.test(value), { error: RULE.forbiddenCharacter });

/** Untrusted client input. Any field outside the four listed is rejected. */
export const ConfigurationInputSchema = z.strictObject(
  {
    audience: rawText,
    region: rawText,
    industry: rawText.optional(),
    languages: z.array(rawText, { error: RULE.invalidType }),
  },
  {
    error: (issue) =>
      issue.code === "unrecognized_keys" ? RULE.unrecognizedKeys : RULE.invalidType,
  },
);

export type ConfigurationInput = z.input<typeof ConfigurationInputSchema>;

/** NFC, trim, and collapse each whitespace run to one space. */
function normalizeText(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ");
}

function lengthBounded(min: number, max: number) {
  return z.string().min(min, { error: RULE.tooShort }).max(max, { error: RULE.tooLong });
}

const NormalizedConfigurationSchema = z.object({
  audience: lengthBounded(2, 200),
  region: lengthBounded(2, 100),
  industry: lengthBounded(2, 100).optional(),
  languages: z
    .array(z.string().regex(ISO_639_1_SHAPE, { error: RULE.invalidLanguageCode }))
    .min(1, { error: RULE.tooFewLanguages })
    .max(5, { error: RULE.tooManyLanguages }),
});

/**
 * Validates then normalizes a Configuration_Input into the canonical
 * Research_Configuration. Letter case of audience, region, and industry is
 * preserved; language codes are lowercased and de-duplicated keeping the
 * first occurrence; an empty industry is dropped.
 */
export const ResearchConfigurationSchema = ConfigurationInputSchema.transform((input) => {
  const industry = input.industry === undefined ? "" : normalizeText(input.industry);
  const languages = [...new Set(input.languages.map((code) => normalizeText(code).toLowerCase()))];
  return {
    audience: normalizeText(input.audience),
    region: normalizeText(input.region),
    ...(industry === "" ? {} : { industry }),
    languages,
  };
}).pipe(NormalizedConfigurationSchema);

export type ResearchConfiguration = z.infer<typeof ResearchConfigurationSchema>;
