# Implementation Plan: Provider Integration

## Overview

Implementation language: TypeScript (Node.js for Vitest and `packages/contracts`; Deno-compatible code under `supabase/functions/research/`), as defined in the design. Requirement references use the form `N.M`, meaning criterion M of Requirement N in `requirements.md`. Decision references (D1 to D18, RD1 to RD3) point to `requirements.md` and `design.md`.

Tasks are ordered by dependency:

1. Contracts package: `Source_Type`, `ProviderEnvSchema`, the `BackendEnvSchema` refactor, exports, and `.env.example`.
2. Application layer: `ProviderError`, the four Provider_Ports with their normalized value schemas, and `ProviderConfiguration`.
3. Security primitives: URL_Guard, Source_Catalog with host matching (D18), Country_Code table, and shared text normalization.
4. Guarded HTTP client, HTTP status classifier, and Fake_HTTP_Client.
5. The four Adapters (Gemini, Tavily search, Tavily extraction, World Bank) with hand-written fixtures and mocked-HTTP tests, then the Provider_Factory.
6. In-memory Provider doubles, Port_Contract_Suites, round-trip, fixture hygiene, and credential-leak tests.
7. `mod.ts` exports and Architecture_Test additions.
8. Opt-in Live_Provider_Check.
9. Documentation and steering updates (Requirement 17).
10. Completion checks (Requirement 18).

The design's sixteen Correctness Properties are exhaustive or parametrized tests over enumerated, hand-written fixture lists (Decision D8). Per `.kiro/steering/testing.md` section 12, no property-based testing library is added. Each property has its own test sub-task and is tagged in its test file with `// Feature: provider-integration, Property N: <title>`.

Test sub-tasks that Requirements 14 and 15 make mandatory are not marked optional. Only tests that add coverage beyond those requirements carry the `*` postfix. This spec adds no database migration, no Edge Function route, no Supabase repository, no runtime dependency beyond Zod, no provider SDK, and no workspace package. The default test suite needs no network access and no provider credentials.

## Tasks

- [x] 1. Add provider contracts to the contracts package
  - [x] 1.1 Implement the Source_Type schema
    - Create `packages/contracts/src/source-type.ts` with `SOURCE_TYPES` (`community`, `tech_community`, `developer_issues`, `reviews`, `web`, `official_statistics`), `SourceTypeSchema` (Zod enum), and the inferred `SourceType` type
    - Import only Zod and use explicit `.ts` extensions in relative imports
    - _Requirements: 2.1, 13.6_

  - [x] 1.2 Implement the provider environment schema and refactor `BackendEnvSchema`
    - Create `packages/contracts/src/provider-env.ts` with `PROVIDER_CREDENTIAL_ENV_FIELDS` (the five fields `LLM_PROVIDER` as literal `gemini`, `LLM_API_KEY`, `LLM_MODEL`, `SEARCH_PROVIDER` as literal `tavily`, `SEARCH_API_KEY`, copied exactly from the current inline definitions), a shared positive safe-integer string-to-number refinement, `ProviderEnvSchema` (the five fields plus `LLM_TIMEOUT_MS`, `SEARCH_TIMEOUT_MS`, `EXTRACTION_TIMEOUT_MS`, `ECONOMIC_DATA_TIMEOUT_MS`, `PROVIDER_MAX_RESPONSE_BYTES`, `LLM_MAX_INPUT_CHARS`, `LLM_MAX_OUTPUT_TOKENS`, `EXTRACTION_MAX_CONTENT_CHARS`), the inferred `ProviderEnv` type, and `parseProviderEnv`
    - A missing, empty, out-of-set, non-integer, zero, negative, or unsafe value fails with an error that names the variable and never contains the value, using the same convention as `parseResearchCoreEnv`
    - Define no separate extraction credential variable and no base URL variable; hold no fallback values in code
    - Edit `packages/contracts/src/env.ts` to spread `PROVIDER_CREDENTIAL_ENV_FIELDS` into `BackendEnvSchema` in place of the five inline definitions, leaving every other field and `parseBackendEnv` unchanged
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_

  - [x] 1.3 Export the new schemas from the package entry point
    - Add named re-exports of `SOURCE_TYPES`, `SourceTypeSchema`, `SourceType`, `ProviderEnvSchema`, `parseProviderEnv`, `ProviderEnv`, and `PROVIDER_CREDENTIAL_ENV_FIELDS` to `packages/contracts/src/index.ts`
    - Add no dependency beyond Zod and no Node built-in, React, Next.js, Supabase, or provider SDK import
    - _Requirements: 2.1, 3.1, 13.6_

  - [x] 1.4 Document the provider settings in `.env.example`
    - Add a `--- Provider Integration ---` subsection in the Server_Secrets group, after the search provider subsection and before the cache subsection, with the eight new variables and the Decision D6 reference values (`LLM_TIMEOUT_MS=60000`, `SEARCH_TIMEOUT_MS=15000`, `EXTRACTION_TIMEOUT_MS=30000`, `ECONOMIC_DATA_TIMEOUT_MS=10000`, `PROVIDER_MAX_RESPONSE_BYTES=2000000`, `LLM_MAX_INPUT_CHARS=200000`, `LLM_MAX_OUTPUT_TOKENS=8192`, `EXTRACTION_MAX_CONTENT_CHARS=50000`), each with a one-line comment
    - Use no `NEXT_PUBLIC_` prefix and no real secret value; keep the five existing variables defined once
    - _Requirements: 3.8, 3.5, 3.6_

  - [x] 1.5 Write tests for the provider environment schema
    - **Property 1: Provider environment validation rejects every invalid category**
    - **Property 2: `BackendEnvSchema` is unchanged by this spec**
    - Property 1: a fixed fixture list with one valid input at the D6 reference values, then for each variable a missing, empty, out-of-set or wrong-pattern case, and for each of the eight numeric variables a non-integer, zero, negative, and unsafe-integer case; assert the error names only the offending variable and contains no attempted value; assert `LLM_PROVIDER` accepts only `gemini` and `SEARCH_PROVIDER` only `tavily`
    - Property 2: a fixed fixture list of complete `BackendEnvSchema` inputs with one field varied to valid, missing, or invalid, each labeled with the expected outcome from before this spec; assert the same `success` value and parsed data, and leave the assertions of the existing `env.test.ts` textually unchanged and passing
    - **Validates: Requirements 3.3, 3.4, 15.7**

  - [x] 1.6 Write unit tests for the Source_Type schema
    - Assert the six values, rejection of an unknown value, and that `SOURCE_TYPES` is exported through the package entry point
    - _Requirements: 2.1_

- [x] 2. Checkpoint - Contracts complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Implement the application layer: errors, ports, and configuration
  - [x] 3.1 Implement `ProviderError` and the Failure_Code mapping
    - Create `supabase/functions/research/application/provider-error.ts` with `PROVIDER_ERROR_CODES` (the twelve codes including `QUOTA_EXCEEDED`), `ProviderErrorCode`, the frozen `RETRYABLE` table (`RATE_LIMITED`, `TIMEOUT`, `NETWORK_ERROR`, `UNAVAILABLE` retryable; all others not), the frozen `SAFE_PROVIDER_MESSAGES` table with one fixed sentence per code, the `ProviderError` class (code, provider `gemini`, `tavily`, or `world-bank`, operation, retryable, optional `retryAfterSeconds` kept only for `RATE_LIMITED`, original cause stored through the native `Error` `cause` option and never serialized), and the total `providerErrorToFailureCode`
    - Map `TIMEOUT` to `timeout`, `INVALID_OUTPUT` to `invalid_output`, `INVALID_REQUEST` and `UNSAFE_URL` to `internal_error`, and the remaining seven codes to `provider_error`
    - Import only the Domain_Layer or contracts `FailureCode` type; no `infra/` or `testing/` import
    - _Requirements: 7.1, 7.7, 7.8, 7.9, 7.10, 7.12, 1.3_

  - [x] 3.2 Define the four Provider_Ports and their normalized value schemas
    - Create under `application/ports/`: `llm-provider.ts` (`LLMRequestFieldsSchema` with 0 to 50 untrusted parts, temperature 0 to 2, positive integer output tokens; `LLMRequest<T>` with a typed `outputSchema`; `LLMResponse<T>`; `LLMProvider.generate`), `search-provider.ts` (the five-value searchable enum, strict `SearchRequestSchema` with defaults 10 and `basic`, `SearchResultSchema`, `SearchProvider.search`), `extraction-provider.ts` (`ExtractionRequestSchema`, `ExtractedContentSchema` with a 64-character lowercase hex hash, `ExtractionProvider.extract`), and `economic-data-provider.ts` (the three-value `Indicator_Code` enum, `IndicatorRequestSchema` with letters-only 2 to 3 character codes, 1 to 10 codes, years 1960 to the current year, end not before start and at most 20 later, `IndicatorObservationSchema` with a nullable value, `EconomicDataProvider.getIndicator`)
    - Infer every TypeScript type from its schema; use only Domain_Layer types, contracts types, Zod, and standard TypeScript types
    - Put no Gemini, Tavily, or World Bank request or response type, no provider host name, and no credential variable name in these files
    - _Requirements: 1.1, 1.2, 8.1, 8.2, 8.7, 10.1, 10.2, 10.3, 10.7, 11.1, 11.3, 12.1, 12.2, 12.7, 13.1, 13.4_

  - [x] 3.3 Implement the provider configuration type and mapper
    - Create `application/provider-settings.ts` with the `ProviderConfiguration` interface (llm, search, extraction, economicData sections, `maxResponseBytes`, `llmMaxInputChars`, `llmMaxOutputTokens`) and `toProviderConfiguration(env)` that maps validated `ProviderEnv` output and holds no fallback values
    - _Requirements: 3.1, 3.7, 3.9, 1.5_

  - [x] 3.4 Write tests for `ProviderError`
    - **Property 6: `providerErrorToFailureCode` is total**
    - Property 6: for all twelve codes assert the exact Failure_Code from the design and that no code is unmapped
    - Assert the retryable flag of every code, that `retryAfterSeconds` is kept only for `RATE_LIMITED`, that the message is the fixed sentence per code, and that the twelve codes are exactly the Glossary set
    - Serialize one instance per code with a sensitive cause attached and assert the serialized form excludes the cause, stack, response bodies, request bodies, credentials, and Untrusted_Content
    - **Validates: Requirements 7.1, 7.7, 7.8, 7.9, 7.10, 7.12, 15.6**

  - [x] 3.5 Write unit tests for the ports and the configuration mapper
    - Assert that the searchable Source_Type list equals `SOURCE_TYPES` minus `official_statistics`, the `SearchRequestSchema` defaults and trimming, the `LLMRequest` part-count limit of 50, and that `toProviderConfiguration` maps each field without defaults
    - _Requirements: 8.2, 10.2, 10.3, 3.1_

- [x] 4. Implement the security primitives
  - [x] 4.1 Implement the URL_Guard
    - Create `infra/providers/url-guard.ts` with `isAcceptableExtractionUrl(rawUrl)`: accept only absolute `http` or `https` URLs of at most 2048 characters; reject user information, `localhost` and `.localhost`, `.local`, `.internal`, `.arpa` hosts, dotless hosts, non-default ports, and every IPv4 and IPv6 literal in the design's rejection table including IPv4-mapped IPv6 and `169.254.169.254`, and IPv4 decimal, octal, and hexadecimal shorthand forms
    - Perform no DNS resolution and no network call
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.9, 6.8_

  - [x] 4.2 Write tests for the URL_Guard
    - **Property 4: The URL_Guard accepts or rejects a URL exactly according to Requirement 6**
    - A fixed labeled list with, for each rule of Requirement 6 criteria 1 to 6, at least one accepted boundary case and one rejected case: 2048 and 2049 character URLs, `ftp:` and `javascript:` schemes, user information, each rejected suffix, a dotless host, each IPv4 and IPv6 range of the design table, each shorthand IPv4 form, an IPv4-mapped IPv6 form, `169.254.169.254`, and non-default ports on both schemes
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 15.5**

  - [x] 4.3 Implement the Source_Catalog and host matching
    - Create `infra/providers/source-catalog.ts` with the frozen read-only `SOURCE_CATALOG` (`community`, `tech_community`, `developer_issues` with a path rule, `reviews`, and `web` with an empty domain list), `isGithubIssueOrDiscussionPath`, `hostMatchesDomain(hostname, domain)` (lowercased hostname equals the domain or ends with a period plus the domain; fails closed for a trailing-period hostname), and `isUrlInSourceType(url, sourceType)` that checks the scheme, the parsed hostname only (never the raw URL string), and the path rule
    - Keep `hostMatchesDomain` internal to `infra/providers/`; `SOURCE_CATALOG` is the only catalog export for `mod.ts`
    - Add no forum domain beyond the lists of Decision D11 and no Hacker News Algolia or GitHub Search API code
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.9, 2.10, 2.11, 2.12, 10.8_

  - [x] 4.4 Write tests for the Source_Catalog host matching
    - **Property 16: Source_Catalog host matching accepts the exact domain and true subdomains only**
    - For each Source_Type with a domain list and each of its domains: the exact domain, a `www.` subdomain, a deeper subdomain, an uppercase hostname, and the negative cases `evilreddit.com`-style suffix lookalikes, `reddit.com.evil.io`-style prefix lookalikes, the domain only in user information (`https://reddit.com@evil.io/`), only in the path, query, or fragment, and a hostname with a trailing period; use an issue path for `developer_issues` so only the host decides
    - Assert `web` accepts every `http` and `https` URL regardless of host and rejects other schemes, and assert the `developer_issues` path rule rejects repository root, README, and other `github.com` paths while accepting `/issues/` and `/discussions/`
    - Assert the catalog contents of Requirement 2 criterion 2 and that the catalog is frozen
    - **Validates: Requirements 2.2, 2.10, 2.11, 2.12, 10.8, 15.12**

  - [x] 4.5 Implement the Country_Code mapping table
    - Create `infra/providers/country-codes.ts` with the frozen `TAVILY_COUNTRY_BY_CODE` table from uppercase ISO 3166-1 alpha-2 codes to the Tavily `country` values, with one entry per country in Tavily's documented `country` enumeration
    - _Requirements: 10.15, 10.16_

  - [x] 4.6 Implement the shared text normalization helpers
    - Create `infra/providers/normalize-text.ts` with `stripControlCharacters` (removes Unicode control characters other than ordinary whitespace and keeps all other text unchanged) and `truncateText` (returns the text cut to a maximum length and whether it was cut), used by both the search and the extraction Adapters
    - _Requirements: 10.10, 11.4, 11.5_

- [x] 5. Implement the guarded HTTP client and test client
  - [x] 5.1 Implement the guarded HTTP client
    - Create `infra/providers/http-client.ts` with the `HttpClient` type (Web-standard `fetch` signature), the `ALLOWED_HOSTS` set (`generativelanguage.googleapis.com`, `api.tavily.com`, `api.worldbank.org`), and `createGuardedHttpClient(rawClient, { timeoutMs, maxResponseBytes })` returning `requestJson(url, init, provider, operation)`
    - Reject a non-HTTPS URL or a host outside `ALLOWED_HOSTS` with `UNSAFE_URL` before sending; send with `redirect: "manual"` and raise `INVALID_RESPONSE` for a redirect status; abort at the timeout with `TIMEOUT`; map other client rejections to `NETWORK_ERROR`; read the body through the stream reader and raise `RESPONSE_TOO_LARGE` as soon as the running size exceeds the cap; raise `INVALID_RESPONSE` for a 2xx response with a non-JSON content type or an unparseable body; return `{ status, headers, json }` without a verdict for non-2xx statuses; clear the timer in `finally`
    - Hold each base URL as a constant in code, read no environment variable, and send no Untrusted_Content, user identifier, or session identifier in headers
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 3.7, 1.5, 7.6_

  - [x] 5.2 Implement the HTTP status classifier
    - Create `infra/providers/http-status-classifier.ts` with `classifyHttpFailure(status, headers)` returning the Provider_Error_Code and optional `retryAfterSeconds`: 401 and 403 to `AUTHENTICATION_FAILED`; 429 to `RATE_LIMITED` with the seconds form of a valid `Retry-After`; 432 and 433 to `QUOTA_EXCEEDED`; 500 to 599 to `UNAVAILABLE`; 400, 404, 413, 422, and every other unlisted 4xx (including the undocumented 434) to `INVALID_REQUEST`
    - _Requirements: 7.2, 7.3, 7.4, 7.5, 7.12, 7.11_

  - [x] 5.3 Implement the Fake_HTTP_Client
    - Create `testing/fake-http-client.ts`: an `HttpClient` that returns scripted responses (status, headers, body, optional delay that honors the abort signal, scripted network failure, scripted redirect) from Provider_Fixtures, and records each request URL, method, header names with the credential header value available only for assertions on placement, and body
    - Make an unscripted request fail loudly; export nothing from `testing/` through `mod.ts`
    - _Requirements: 14.7, 15.9_

  - [x] 5.4 Write tests for the guarded HTTP client
    - **Property 3: The outbound host allow-list accepts exactly the three Allowed_Hosts over HTTPS**
    - Property 3: a fixed list with each Allowed_Host over HTTP and HTTPS, with a different port, a subdomain, an Allowed_Host as a path segment of another host, and a case or trailing-dot variant; assert a request is sent only for HTTPS exact-hostname matches and `UNSAFE_URL` with no request recorded otherwise
    - Assert a redirect status gives `INVALID_RESPONSE`, a request past the timeout gives `TIMEOUT` (use a small `timeoutMs` and the Fake_HTTP_Client delay), a client rejection gives `NETWORK_ERROR`, a body over the cap gives `RESPONSE_TOO_LARGE` without reading the rest of the stream, a 2xx non-JSON content type or invalid JSON gives `INVALID_RESPONSE`, and a non-2xx non-JSON body returns the status and headers without raising
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 15.2**

  - [x] 5.5 Write tests for the HTTP status classifier
    - **Property 5: HTTP failure classification is total and matches the fixed table**
    - A fixed list with 400, 401, 403, 404, 413, 422, 429 with and without a valid `Retry-After` (and with an invalid one), 432, 433, 500, 503, plus unlisted statuses 402, 434, and 451 (unlisted 4xx, mapping to `INVALID_REQUEST`) and 501 (a 5xx, mapping to `UNAVAILABLE`); assert the code, `retryAfterSeconds`, and the retryable flag of the resulting `ProviderError`
    - **Validates: Requirements 7.2, 7.3, 7.4, 7.5, 7.7, 7.12**

  - [x] 5.6 Write unit tests for the Fake_HTTP_Client
    - Assert scripted status, headers, body, delay, abort handling, network failure, and request recording, and that an unscripted request fails
    - _Requirements: 14.7_

- [x] 6. Checkpoint - Primitives and HTTP layer complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement the Adapters and the Provider_Factory
  - [x] 7.1 Implement the Gemini_Adapter
    - Create `infra/providers/gemini-adapter.ts` with `makeGeminiAdapter(config, guardedClient, options?)` posting to `https://generativelanguage.googleapis.com/v1beta/models/{LLM_MODEL}:generateContent` with `LLM_API_KEY` only in the `x-goog-api-key` header
    - Reject, before any request, input over `LLM_MAX_INPUT_CHARS`, a temperature outside 0 to 2, and output tokens outside 1 to `LLM_MAX_OUTPUT_TOKENS` with `INVALID_REQUEST`; use the model from configuration only
    - Build a per-request 128-bit random boundary token through an injectable generator (regenerate when any Untrusted_Content part contains it, give up with `INVALID_REQUEST` after 10 attempts); send the System_Instruction plus the fixed data-not-instructions rule only in `systemInstruction` and each Untrusted_Content part, wrapped in delimiters carrying the token, only in the user `contents`; request `responseMimeType: application/json` and no JSON Schema (RD2); declare no tools
    - Validate the response with a local `GeminiGenerateResponseSchema` (`INVALID_RESPONSE`), map a block reason or a safety, recitation, or prohibited-content finish reason to `CONTENT_BLOCKED`, map `MAX_TOKENS`, empty text, invalid JSON, and `Output_Schema` failure to `INVALID_OUTPUT` with the output text excluded from every serialized field, and return the validated value, the reported model, and token counts when reported
    - Classify non-2xx statuses through `classifyHttpFailure`; perform no retry and no caching
    - Add hand-written fixtures under `testing/fixtures/` (`gemini-success`, `gemini-blocked`, `gemini-max-tokens`, `gemini-invalid-json`, `gemini-schema-mismatch`), each under 20 KB with no content copied from live pages
    - _Requirements: 4.1, 4.3, 4.5, 8.1, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.11, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 13.2, 13.3, 7.11, 15.8_

  - [x] 7.2 Write tests for the Gemini_Adapter
    - **Property 7: Gemini request construction separates trusted and untrusted text and never lets the boundary token collide**
    - **Property 8: LLM request validation enforces its boundaries**
    - Property 7: a fixed list of `(systemInstruction, untrustedContent[])` pairs including content containing the literal `systemInstruction`, instruction-like text, a forged boundary marker, a plausible boundary-shaped substring, and an empty array; assert no untrusted value appears in `systemInstruction.parts[0].text`, every user part is wrapped untrusted content only, and the token occurs in no content part except as its own delimiter
    - Property 8: values at, just inside, and just outside the input-character limit, the temperature range, and the output-token range; assert accepted requests are sent and rejected ones raise `INVALID_REQUEST` with nothing recorded
    - Assert request construction (method, host, path, `x-goog-api-key` placement, no credential in the URL or body, `responseMimeType`, configured model); a token generator that always collides gives `INVALID_REQUEST` after 10 attempts with no request; invalid JSON, a missing field, a wrong type, an empty candidate, `MAX_TOKENS`, a blocked prompt, and a safety stop; a body failing the response schema; and the shared status, redirect, timeout, network, and oversized-body scenarios of Requirement 15 criterion 2
    - **Validates: Requirements 8.3, 8.4, 8.5, 8.6, 8.7, 8.11, 9.3, 9.4, 9.5, 9.6, 15.1, 15.2, 15.3, 15.4**

  - [x] 7.3 Implement the Tavily_Search_Adapter
    - Create `infra/providers/tavily-search-adapter.ts` with `makeTavilySearchAdapter(config, guardedClient)` posting to `https://api.tavily.com/search` with `SEARCH_API_KEY` only in the `Authorization` header
    - Validate the request with `SearchRequestSchema` and resolve the optional Country_Code through `TAVILY_COUNTRY_BY_CODE`; raise `INVALID_REQUEST` with no request for an invalid request, `official_statistics`, a malformed Country_Code, or a code absent from the table; send `include_domains` only when the Source_Type has a domain list, `country` only when a Country_Code was supplied, and request no answer, no raw content, and no images
    - Execute exactly one provider search per request, with no suppression of `web`, no substitution of one Source_Type for another, and no fallback on an empty result
    - Validate the response with a local `TavilySearchResponseSchema` (`INVALID_RESPONSE`); keep a result only when `isUrlInSourceType` accepts it, de-duplicate by exact URL keeping the first, truncate title to 300 and snippet to 2000 characters with control characters stripped, set `host` to the parsed lowercase hostname, cap at the maximum result count, carry no field presenting the Country_Code as result origin, and return an empty list for zero acceptable results
    - Add fixtures `tavily-search-success`, `tavily-search-empty`, `tavily-search-schema-mismatch`, and `tavily-search-mixed-acceptability` (lookalike hosts, bad path, non-HTTP scheme, duplicates, long text, control characters)
    - _Requirements: 2.4, 2.5, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 4.2, 4.3, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10, 10.11, 10.12, 10.13, 10.14, 10.15, 10.16, 10.17, 10.18, 13.2, 13.3, 7.11, 15.8_

  - [x] 7.4 Write tests for the Tavily_Search_Adapter
    - **Property 9: Search request validation enforces its boundaries, including Country_Code resolution**
    - **Property 10: Search result normalization filters, de-duplicates, truncates, and strips control characters correctly**
    - Property 9: values at, just inside, and just outside the query bounds 1 to 400 (after trimming) and the result bounds 1 to 20, `official_statistics`, lowercase and three-letter Country_Codes, an uppercase code present and one absent from the table, and no code; assert acceptance or `INVALID_REQUEST` with no request, and the exact Tavily `country` value for accepted codes
    - Property 10: one mixed result list with an acceptable result, a non-HTTP(S) URL, a host outside the domain list, `evilreddit.com` and `reddit.com.evil.io` lookalikes, a failing GitHub path, two results sharing a URL, titles and snippets at, under, and over their limits, and control characters mixed with ordinary whitespace; assert only the acceptable first-occurrence results remain with length limits met and no stray control characters
    - Assert request construction (method, host, path, `Authorization` header, body fields, `include_domains` for every searchable Source_Type, none for `web`, no `country` without a code, no answer, raw content, or images), that a lookalike is discarded for each domain list, that one request is sent per search with no fallback after an empty result, that zero acceptable results return `[]`, and the shared failure scenarios of Requirement 15 criterion 2
    - **Validates: Requirements 2.8, 2.11, 2.12, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10, 10.11, 10.12, 10.13, 10.15, 10.16, 10.17, 15.1, 15.2, 15.12**

  - [x] 7.5 Implement the Tavily_Extraction_Adapter
    - Create `infra/providers/tavily-extraction-adapter.ts` with `makeTavilyExtractionAdapter(config, guardedClient)` posting to `https://api.tavily.com/extract` with `SEARCH_API_KEY` only in the `Authorization` header and `include_images: false`
    - Validate the URL with `isAcceptableExtractionUrl` before building a request and raise `UNSAFE_URL` with no request on failure; fetch no target URL directly
    - Validate the response with a local `TavilyExtractResponseSchema` (`INVALID_RESPONSE`, also when the URL is in neither array); raise `CONTENT_BLOCKED` for a failed result or empty text; strip control characters, truncate at `EXTRACTION_MAX_CONTENT_CHARS` and set the truncated flag, and compute the lowercase hex SHA-256 over the stored (stripped and truncated) text through `crypto.subtle`
    - Add fixtures `tavily-extract-success`, `tavily-extract-failed-result`, `tavily-extract-missing-entry`, and `tavily-extract-schema-mismatch`
    - _Requirements: 3.5, 4.2, 4.3, 6.7, 6.8, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 13.2, 13.3, 7.11, 15.8_

  - [x] 7.6 Write tests for the Tavily_Extraction_Adapter
    - **Property 11: Extracted content normalization truncates, flags, and hashes the stored text correctly**
    - **Property 12: The content hash discriminates**
    - Property 11: raw texts that are empty, under, exactly at, and over the limit, and that contain control characters mixed with ordinary whitespace; assert length at most the limit, no stray control characters, `truncated` true exactly when the stripped text exceeded the limit, and the hash equal to the SHA-256 hex of the stored text
    - Property 12: equal-text pairs and one-character-different pairs (ASCII, a multi-byte character, a trailing whitespace change); assert equal hashes for equal texts and different hashes otherwise
    - Assert request construction (method, host, path, header placement, `include_images: false`), `UNSAFE_URL` with no request for a rejected URL, `CONTENT_BLOCKED` for a failed or empty result, `INVALID_RESPONSE` for a missing entry and a schema mismatch, and the shared failure scenarios of Requirement 15 criterion 2
    - **Validates: Requirements 6.7, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 15.1, 15.2**

  - [x] 7.7 Implement the World_Bank_Adapter
    - Create `infra/providers/world-bank-adapter.ts` with `makeWorldBankAdapter(guardedClient)` issuing `GET https://api.worldbank.org/v2/country/{codes joined by ";"}/indicator/{code}?format=json&date={start}:{end}&per_page={perPage}` with no credential header, where `perPage = max(50, codes.length * (endYear - startYear + 1) + 10)`
    - Validate the request with `IndicatorRequestSchema` and raise `INVALID_REQUEST` with no request on failure; detect the World Bank error-shape response first (`INVALID_REQUEST`); validate the success tuple with a local schema (`INVALID_RESPONSE`); raise `RESPONSE_TOO_LARGE` when more than one page is reported
    - Map each row using `countryiso3code` for the code, pass `null` values through unchanged, set `sourceType` to `official_statistics` and `sourceUrl` to the `data.worldbank.org` indicator page, and add the retrieval timestamp
    - Add fixtures `world-bank-success`, `world-bank-error-shape`, `world-bank-multi-page`, `world-bank-null-value`, and a schema-mismatch fixture
    - _Requirements: 3.6, 4.5, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9, 13.2, 13.3, 7.11, 15.8_

  - [x] 7.8 Write tests for the World_Bank_Adapter
    - **Property 13: Indicator request validation enforces its boundaries**
    - **Property 14: Indicator normalization preserves a missing value as null**
    - Property 13: an indicator outside the allow-list, 0 and 11 codes, a code containing a digit (`B2`, `1W`), a lowercase code, a one-letter code, a four-letter code, an end year exactly 20 after the start (accepted), 21 after (rejected), before the start, a start before 1960, and an end year in the future; assert acceptance or `INVALID_REQUEST` with no request, and `per_page` of 220 for 10 codes over 21 years and 50 for one code and one year
    - Property 14: rows with numeric values, `value: null`, a country code, and the `WLD` aggregate; assert the observation value equals the row value, `null` never becoming 0
    - Assert request construction (method, host, path, query, no credential header), `RESPONSE_TOO_LARGE` for a multi-page response, `INVALID_REQUEST` for the error-shape response, `INVALID_RESPONSE` for a schema mismatch, and the shared failure scenarios of Requirement 15 criterion 2
    - **Validates: Requirements 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9, 15.1, 15.2, 15.13**

  - [x] 7.9 Implement and test the Provider_Factory
    - Create `infra/providers/provider-factory.ts` with `makeProviderFactory(config, httpClient)` that builds one guarded client per provider operation with its own timeout and the shared size cap, and returns the four Adapters (no branching until a second `LLM_PROVIDER` or `SEARCH_PROVIDER` value exists)
    - Write a unit test asserting that the factory returns an implementation of each Port, that each Adapter uses the timeout of its own provider operation, and that no environment variable is read
    - _Requirements: 3.9, 1.5, 5.4_

- [x] 8. Checkpoint - Adapters complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Implement the doubles, contract suites, and cross-cutting provider tests
  - [x] 9.1 Implement the in-memory LLM provider double
    - Create `testing/in-memory-llm-provider.ts` with scripted outputs, call recording, and injection of each of the twelve Provider_Error_Codes; validate every scripted output with the request's `Output_Schema` so an invalid scripted output raises `INVALID_OUTPUT`
    - _Requirements: 14.1, 14.6_

  - [x] 9.2 Implement the search, extraction, and economic data doubles
    - Create `testing/in-memory-search-provider.ts`, `in-memory-extraction-provider.ts`, and `in-memory-economic-data-provider.ts`, each with scripted responses validated by the Port's normalized schema, call recording, request validation matching the Port schema, and injection of each Provider_Error_Code
    - Export nothing from `testing/` through `mod.ts`
    - _Requirements: 14.1_

  - [x] 9.3 Implement the LLM and search Port_Contract_Suites
    - Create `testing/contracts/llm-provider.contract.ts` and `search-provider.contract.ts`, each exporting a suite parameterized by a factory that asserts input validation, normalized output validity, error normalization to `ProviderError`, and the absence of credentials in errors
    - _Requirements: 14.2, 14.5_

  - [x] 9.4 Implement the extraction and economic data Port_Contract_Suites
    - Create `testing/contracts/extraction-provider.contract.ts` and `economic-data-provider.contract.ts` with the same assertions as task 9.3
    - _Requirements: 14.2, 14.5_

  - [x] 9.5 Run every suite against the doubles and the Adapters
    - Add test files that invoke each Port_Contract_Suite against its In_Memory_Provider_Double through its own scripted-response mechanism with no Fake_HTTP_Client, and against its Adapter driven by the Fake_HTTP_Client
    - _Requirements: 14.3, 14.4, 14.5_

  - [x] 9.6 Write the round-trip and fixture hygiene tests
    - **Property 15: Normalized values round-trip through JSON**
    - Property 15: for every `SearchResult`, `ExtractedContent`, and `IndicatorObservation` produced from the fixtures, serialize to JSON, parse with the matching schema, and assert equality
    - Assert that every file in `testing/fixtures/` is valid JSON, is at most 20 KB, and contains no `http` URL on a host outside the fixed example and catalog hosts that would indicate content copied from live pages
    - Assert that no normalized value schema contains a provider-specific field name or a raw provider response field
    - **Validates: Requirements 13.4, 13.5, 15.8**

  - [x] 9.7 Write the credential protection and error serialization tests
    - For each Adapter, drive the Fake_HTTP_Client through the failure scenarios and assert each sent request carries its credential only in its own header on its own host, that the World_Bank_Adapter sends no credential, that no credential appears in any request URL, query string, or body, and that no credential value appears in any thrown `ProviderError` serialization, normalized value, or captured log output
    - Assert that a Gemini `INVALID_OUTPUT` error built from a fixture whose candidate contains a fake key string serializes without the candidate text, and that an Untrusted_Content part never appears in a serialized error
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5, 5.7, 9.8, 15.6**

- [x] 10. Checkpoint - Doubles and contract suites pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Wire the public surface and extend the architecture tests
  - [x] 11.1 Export the provider surface from `mod.ts`
    - Edit `supabase/functions/research/mod.ts` to export the four Port interfaces with their request, response, and normalized value types and schemas; `ProviderError`, `PROVIDER_ERROR_CODES`, `ProviderErrorCode`, `providerErrorToFailureCode`; `ProviderConfiguration` and `toProviderConfiguration`; `makeProviderFactory`; `createGuardedHttpClient` and `HttpClient`; `ALLOWED_HOSTS`; `isAcceptableExtractionUrl`; and the read-only `SOURCE_CATALOG` and `TAVILY_COUNTRY_BY_CODE`
    - Export no Adapter module path that contains a provider name other than through the factory, nothing from `testing/`, and no test double
    - Keep every relative import on an explicit `.ts` extension so `deno check` passes with the existing `deno.json`
    - _Requirements: 1.7, 1.9, 2.6_

  - [x] 11.2 Extend the Architecture_Test
    - Edit `supabase/functions/research/architecture-test.test.ts` to add `scanProviderCoupling` for `domain/` and `application/` non-test files: fail on a `fetch(` call or `globalThis.fetch` reference, on the host literals `generativelanguage.googleapis.com`, `api.tavily.com`, and `api.worldbank.org`, and on the names `LLM_API_KEY` and `SEARCH_API_KEY`
    - Add a scan of `infra/providers/` non-test files that fails on a direct `process.env` or `Deno.env` read (Adapters read no environment variable) and on a global `fetch` call outside `http-client.ts`
    - Add a check that the Port files under `application/ports/` import nothing from `infra/` or `testing/` and that no module path or type name in the Application_Layer refers to Gemini, Tavily, or World Bank response shapes
    - Add negative checks that run each new rule against small in-memory violating samples, proving every rule can fail; keep the existing rules and assertions unchanged
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.8_

  - [x] 11.3 Extend the `mod.ts` boundary tests and confirm Deno portability
    - Edit `supabase/functions/research/mod.test.ts`: add the new export names (`makeProviderFactory`, `ProviderError`, `providerErrorToFailureCode`, `SOURCE_CATALOG`, `isAcceptableExtractionUrl`, `createGuardedHttpClient`) to the expected list, and restrict the forbidden-SDK specifier regex to bare package specifiers (not relative paths) if any relative specifier now contains a provider name; keep the no-`testing/` and no-test-double rules
    - Assert that `apps/web` imports no module of the Research Core and reads no provider credential variable, that no `package.json` under the repository gains a Gemini or Tavily SDK or any runtime dependency beyond Zod for this spec, that no migration was added, and that the research directory still has no `index.ts`
    - Confirm the existing `deno-portability.test.ts` type checks `mod.ts` and runs the Deno-native tests without `--allow-net`, `--allow-env`, or write access, and make no change to it unless the new modules require one
    - _Requirements: 1.6, 1.7, 1.9, 1.10, 15.11_

- [x] 12. Add the opt-in Live_Provider_Check
  - [x] 12.1 Add the live configuration and script
    - Create `vitest.live.config.mjs` with the same contracts `resolve.alias` as `vitest.config.mjs`, `include` of `supabase/functions/research/testing/live/**/*.live.test.ts`, no `setupFiles` (so real `fetch` and shell credentials are available), and `passWithNoTests: false`
    - Add `"test:providers:live": "vitest run --config vitest.live.config.mjs"` to the root `package.json` and leave `test`, `check`, and `typecheck` unchanged
    - Add `supabase/functions/research/testing/live/**` to `test.exclude` in `vitest.config.mjs` so the default configuration never runs it
    - _Requirements: 16.3, 16.1_

  - [x] 12.2 Implement the Live_Provider_Check test
    - Create `supabase/functions/research/testing/live/live-provider-check.live.test.ts` that builds the Provider_Factory with the real `fetch` and runs one minimal real call per Adapter (one Gemini `generate`, one Tavily `search`, one Tavily `extract`, one World Bank `getIndicator`), asserting each result against its normalized schema
    - Skip the Gemini checks without `LLM_API_KEY` and the Tavily checks without `SEARCH_API_KEY`, each with an explicit `console.log` line; run the World Bank check without a credential
    - Print no credential value and no full response body
    - _Requirements: 16.1, 16.2, 16.4_

  - [x] 12.3 Write the exclusion test for the Live_Provider_Check
    - Add a test under `scripts/` that reads `package.json` and `vitest.config.mjs` and asserts the `test` and `check` scripts do not reference `test:providers:live` or the live config, the live path is in the default `test.exclude`, and the live config includes only the live test glob
    - _Requirements: 16.3_

- [x] 13. Update documentation and steering files
  - [x] 13.1 Confirm the `doc/spec-project.md` edits
    - Applied ahead of task execution: sections 1.3, 4 (opening line plus new 4.5 Economic Data Provider), 6.2, 8.1, and 19.1 now carry the Decision D1 wording (Hacker News and GitHub Issues through Tavily search restricted by Source_Type, World Bank Open Data as the only keyless public-data adapter)
    - No further edit is needed; the documentation test in task 13.4 confirms the final state, including no occurrence of `Algolia` or `GitHub Search API`
    - _Requirements: 17.1, 17.5_

  - [x] 13.2 Confirm the steering file edits
    - Applied ahead of task execution: `architecture.md`, `tech-stack.md`, `security.md`, `testing.md`, `coding-standards.md`, `spec-roadmap.md`, and `project-structure.md` were updated per the design's documentation table (`product.md` already compatible and left as-is)
    - No further edit is needed; the documentation test in task 13.4 confirms the final state
    - _Requirements: 17.2, 17.3, 17.5_

  - [x] 13.3 Update `CONTRIBUTING.md`
    - Add a Provider Integration subsection under the Research Core section covering the location (`application/ports/`, `infra/providers/`), the four Provider_Ports and Adapters, the Source_Catalog and its read-only export, the three-host outbound allow-list, the new environment variables, how to run the Adapter tests (`pnpm vitest run supabase/functions/research`), how to run `pnpm test:providers:live` and which credentials it needs, and the scope boundary (no cache, retry, queue, agent, Edge Function route, or migration; those belong to Specs 04 to 06)
    - Record that any future direct server-side fetch of external URLs requires resolved-IP validation, redirect validation, and DNS rebinding protection under `.kiro/steering/security.md` section 8
    - _Requirements: 17.4, 6.9_

  - [x] 13.4 Write the documentation consistency test
    - Add `scripts/check-provider-docs.test.ts` that scans `doc/`, `.kiro/steering/`, `README.md`, and `CONTRIBUTING.md` and asserts there is no occurrence of `Algolia` or `GitHub Search API` (the design's replacement text uses neither term), that `CONTRIBUTING.md` mentions the provider layer location, `test:providers:live`, and the host allow-list, and that `.kiro/steering/tech-stack.md` names World Bank as the only keyless public-data addition, and that `.kiro/steering/architecture.md` names `EconomicDataProvider`
    - _Requirements: 17.2, 17.3, 17.4, 17.5_

- [x] 14. Final checkpoint - Completion checks
  - Run the aggregate `pnpm check` and ensure type checking, linting, formatting, tests, and the existing guard checks report zero failures; confirm the Deno portability test passes or logs its explicit skip line
  - Confirm no unused dependency, export, or code was introduced, that the assertions of the existing Research Core tests are textually unchanged and still pass, and that the architecture, project-structure, tech-stack, security, testing, and coding-standards steering files are satisfied as updated
  - Ask the user if questions arise.
  - _Requirements: 18.1, 18.2, 18.3, 18.4_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; every test required by Requirements 13 to 15 is a non-optional task
- Each task references specific requirements for traceability; a reference `N.M` means criterion M of Requirement N
- Correctness properties are exhaustive or parametrized tests over hand-written fixture lists, and no property-based testing library is added
- Tests need no network access, database, or provider credentials; the hermetic Vitest setup makes an unmocked `fetch` fail loudly, and Deno-based steps skip with an explicit log line when Deno is absent
- Test files sit beside their implementation; fixtures live in `testing/fixtures/` and are hand-written
- `tasks.meta.json` is generated by Kiro during task execution and is not created by this document

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.4"] },
    { "id": 1, "tasks": ["1.3"] },
    { "id": 2, "tasks": ["1.5", "1.6"] },
    { "id": 3, "tasks": ["2"] },
    { "id": 4, "tasks": ["3.1", "4.1", "4.3", "4.5", "4.6"] },
    { "id": 5, "tasks": ["3.2", "3.3", "3.4", "4.2", "4.4", "5.1"] },
    { "id": 6, "tasks": ["3.5", "5.2", "5.3"] },
    { "id": 7, "tasks": ["5.4", "5.5", "5.6"] },
    { "id": 8, "tasks": ["6"] },
    { "id": 9, "tasks": ["7.1", "7.3", "7.5", "7.7"] },
    { "id": 10, "tasks": ["7.2", "7.4", "7.6", "7.8", "7.9"] },
    { "id": 11, "tasks": ["8"] },
    { "id": 12, "tasks": ["9.1", "9.2", "9.3", "9.4"] },
    { "id": 13, "tasks": ["9.5", "9.6", "9.7"] },
    { "id": 14, "tasks": ["10"] },
    { "id": 15, "tasks": ["11.1", "12.1", "13.1", "13.2"] },
    { "id": 16, "tasks": ["11.2", "11.3", "12.2", "12.3", "13.3"] },
    { "id": 17, "tasks": ["13.4"] },
    { "id": 18, "tasks": ["14"] }
  ]
}
```
