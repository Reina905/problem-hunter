# Requirements Document

## Introduction

This document defines Spec 03 (Provider Integration) of the Problem Hunter roadmap. Provider Integration delivers the application-defined provider interfaces and their single initial implementations:

- The `LLMProvider` Port and the Gemini_Adapter.
- The `SearchProvider` Port and the Tavily_Search_Adapter, with a Source_Type restriction that reaches communities, Hacker News, GitHub Issues, review sites, and the open web through Tavily domain filtering.
- The `ExtractionProvider` Port and the Tavily_Extraction_Adapter.
- The `EconomicDataProvider` Port and the World_Bank_Adapter, the only keyless public-data adapter.
- Normalization of every provider response into provider-independent, Zod-validated values.
- Centralized, environment-driven Provider_Configuration with server-side secrets.
- A Provider_Error taxonomy, timeouts, rate-limit classification, and response size limits.
- URL safety rules for extraction targets and a fixed allow-list of outbound hosts.
- Separation of trusted System_Instructions from Untrusted_Content at the LLM boundary, and structured output validation.
- In-memory provider doubles, mocked-HTTP adapter tests, and reusable Port_Contract_Suites.
- Documentation and steering updates that record the source strategy of Decision D1.

Provider Integration builds on Foundation (Spec 01) and Research Core (Spec 02). It reuses the Contracts_Package, the `BackendEnvSchema`, the Research_Core layout at `supabase/functions/research/` (`domain/`, `application/ports/`, `infra/`, `testing/`, `mod.ts`, `deno.json`, `tsconfig.core.json`, `tsconfig.json`), the Architecture_Test, the Deno portability test, and the hermetic Vitest setup that removes provider credentials and disables the global `fetch`.

**Out of scope (owned by other specs):**

- The `CacheProvider` Port, the Search Cache, Extraction Cache, AI Analysis Cache, request deduplication, cache keys, retries and backoff, queues, job management, stage orchestration, and the Shared Research Pool (Spec 04).
- URL canonicalization for the Shared Research Pool and the Extraction Cache (Spec 04).
- The four agents, their prompts and prompt versions, query generation, the mapping of a research Region to World Bank country codes, the Evidence Registry, and claims (Spec 05).
- User interface (Spec 06).
- Request rate limiting of public endpoints, usage quotas, and cross-platform hardening (Spec 07).
- Edge Function routes and database migrations. This spec adds none.

Security, validation, and testing are part of this spec, as `.kiro/steering/spec-roadmap.md` requires. Decisions D1 to D17 at the end of this document record the choices that shape the requirements. Open questions for the user are listed after the decisions.

## Glossary

- **Provider_Integration**: The Ports, adapters, normalization schemas, Provider_Configuration, URL_Guard, HTTP_Client, In_Memory_Provider_Doubles, Port_Contract_Suites, and fixtures delivered by this spec.
- **Research_Core**: The code delivered by Spec 02 at `supabase/functions/research/`.
- **Application_Layer**: The `application/` directory of the Research_Core, which defines Ports and depends only on the Domain_Layer, the Contracts_Package, and Zod.
- **Domain_Layer**: The `domain/` directory of the Research_Core.
- **Contracts_Package**: The shared package at `packages/contracts` that holds Zod schemas and inferred types.
- **Port**: An interface defined by the Application_Layer that infrastructure implements.
- **Provider_Port**: One of the four Ports `LLMProvider`, `SearchProvider`, `ExtractionProvider`, and `EconomicDataProvider`.
- **Adapter**: An infrastructure implementation of a Provider_Port, located in `infra/providers/` of the Research_Core.
- **Gemini_Adapter**: The Adapter that implements `LLMProvider` through the Gemini REST API.
- **Tavily_Search_Adapter**: The Adapter that implements `SearchProvider` through the Tavily search endpoint.
- **Tavily_Extraction_Adapter**: The Adapter that implements `ExtractionProvider` through the Tavily extract endpoint.
- **World_Bank_Adapter**: The Adapter that implements `EconomicDataProvider` through the World Bank Open Data API.
- **HTTP_Client**: The injected function, compatible with the Web-standard `fetch` signature, through which every Adapter performs outbound HTTP requests.
- **Allowed_Host**: One of the three fixed outbound hosts `generativelanguage.googleapis.com`, `api.tavily.com`, and `api.worldbank.org`.
- **Provider_Configuration**: The validated provider settings produced by the Provider_Env_Schema.
- **Provider_Env_Schema**: The Zod schema in the Contracts_Package that validates the provider environment variables listed in Decision D6.
- **Provider_Factory**: The composition function that builds the four Adapters from a Provider_Configuration and an HTTP_Client.
- **Source_Type**: One of the closed set `community`, `tech_community`, `developer_issues`, `reviews`, `web`, and `official_statistics`, defined in the Contracts_Package.
- **Source_Catalog**: The fixed mapping from each searchable Source_Type to its domain list and optional URL path rule, defined in the Research_Core (Decision D1).
- **Search_Request**: The provider-independent input of `SearchProvider`: a query, a Source_Type, a maximum result count, a search depth, and an optional Country_Code.
- **Country_Code**: An ISO 3166-1 alpha-2 country code in uppercase that a Search_Request may carry to bias results toward one country.
- **Scope_Limits**: The configurable per-session limits of Research_Core (maximum sources, queries, extractions, analyses, and concurrency) that the default `standard` scope applies. Each `SearchProvider` call counts toward the query limit.
- **Search_Result**: The provider-independent, normalized output item of `SearchProvider`.
- **Extraction_Request**: The provider-independent input of `ExtractionProvider`: one target URL.
- **Extracted_Content**: The provider-independent, normalized output of `ExtractionProvider`.
- **Indicator_Request**: The provider-independent input of `EconomicDataProvider`: one Indicator_Code, a list of country or aggregate codes, and a year range.
- **Indicator_Code**: One World Bank indicator identifier from the closed allow-list `NY.GDP.PCAP.CD`, `IT.NET.USER.ZS`, and `SL.EMP.SELF.ZS`.
- **Indicator_Observation**: The normalized value of one Indicator_Code for one country or aggregate and one year, where the value is a number or null when the World Bank reports no value.
- **LLM_Request**: The provider-independent input of `LLMProvider`: a System_Instruction, a list of Untrusted_Content parts, an Output_Schema, and bounded generation parameters.
- **LLM_Response**: The provider-independent output of `LLMProvider`: the validated structured output, the model identifier reported by the provider, and token usage when reported.
- **System_Instruction**: Trusted instruction text supplied by backend code, never by retrieved content or user input.
- **Untrusted_Content**: Text retrieved from the Internet or derived from user input that an LLM_Request passes to the model as data.
- **Output_Schema**: The Zod schema that the caller of `LLMProvider` supplies to validate the structured output.
- **Provider_Error**: The single normalized error type raised by every Provider_Port implementation, with a Provider_Error_Code, a provider name, an operation name, a retryable flag, an optional retry delay, and an internal cause that is never serialized.
- **Provider_Error_Code**: One of the twelve values `INVALID_REQUEST`, `AUTHENTICATION_FAILED`, `RATE_LIMITED`, `QUOTA_EXCEEDED`, `TIMEOUT`, `NETWORK_ERROR`, `UNAVAILABLE`, `RESPONSE_TOO_LARGE`, `INVALID_RESPONSE`, `INVALID_OUTPUT`, `CONTENT_BLOCKED`, and `UNSAFE_URL`. `QUOTA_EXCEEDED` means the provider reports that the account's plan or usage limit is exhausted (Decision D17).
- **URL_Guard**: The function that decides whether a URL is an acceptable Extraction_Request target.
- **In_Memory_Provider_Double**: A deterministic, network-free implementation of a Provider_Port with scripted responses and failure injection.
- **Port_Contract_Suite**: A reusable test function, parameterized by a factory, that asserts the contract of one Port, following the convention of Spec 02.
- **Fake_HTTP_Client**: A test implementation of the HTTP_Client that returns scripted responses from Provider_Fixtures and records each request.
- **Provider_Fixture**: A hand-written JSON file that represents a provider response, with no content copied from live Internet pages.
- **Architecture_Test**: The automated import-scanning test of the Research_Core delivered by Spec 02.
- **Quality_Check**: A repository-level command that runs type checking, linting, formatting verification, or tests.
- **Live_Provider_Check**: An opt-in test command that calls the real Gemini, Tavily, and World Bank services with real credentials.
- **Web_App**: The Next.js application at `apps/web`.

## Requirements

### Requirement 1: Location, Layering, and Dependencies

**User Story:** As a maintainer, I want the provider layer placed inside the existing Research_Core structure with the same layer rules, so that agents in Spec 05 depend on interfaces and never on Gemini, Tavily, or World Bank details.

#### Acceptance Criteria

1. THE Provider_Integration SHALL define the four Provider_Ports in `supabase/functions/research/application/ports/` and SHALL place the Adapters, the HTTP_Client wrapper, the URL_Guard, the Source_Catalog, and the Provider_Factory in `supabase/functions/research/infra/providers/` (Decision D2).
2. THE Provider_Port definitions SHALL use only Domain_Layer types, Contracts_Package types, Zod types, and standard TypeScript types, and SHALL contain no Gemini, Tavily, or World Bank request or response type.
3. THE Application_Layer SHALL import no module from `infra/` and no module from `testing/`.
4. THE Domain_Layer and THE Application_Layer SHALL contain no reference to the global `fetch` function, no provider host name, and no provider credential variable name.
5. THE Provider_Integration SHALL perform every outbound HTTP request through the injected HTTP_Client, and THE Adapters SHALL read no environment variable directly.
6. THE Provider_Integration SHALL add no runtime dependency beyond Zod, SHALL use no Gemini or Tavily SDK, and SHALL add no new workspace package (Decision D3).
7. THE Provider_Integration SHALL use explicit `.ts` extensions in relative imports and SHALL pass `deno check` on `mod.ts` with the existing `deno.json` import map.
8. THE Architecture_Test SHALL fail WHEN an Application_Layer or Domain_Layer module breaks criterion 2, 3, or 4.
9. THE `mod.ts` entry SHALL export the Provider_Port types, the normalized value types, the Provider_Error type, and the Provider_Factory, and SHALL export nothing from `testing/`.
10. THE Web_App SHALL import no module of the Provider_Integration and SHALL read no provider credential variable.

### Requirement 2: Source Strategy and Source Types

**User Story:** As the Pain Hunter and Market Hunter designer, I want each search restricted to a named Source_Type, so that agents can combine at least two distinct source types through one search provider and every finding shows its source.

#### Acceptance Criteria

1. THE Contracts_Package SHALL define the Source_Type values `community`, `tech_community`, `developer_issues`, `reviews`, `web`, and `official_statistics` as a Zod enum with an inferred type.
2. THE Source_Catalog SHALL map `community` to `reddit.com`, `quora.com`, and `indiehackers.com`; `tech_community` to `news.ycombinator.com`, `lobste.rs`, and `stackoverflow.com`; `developer_issues` to `github.com` with a URL path rule that accepts only issue and discussion pages; and `reviews` to `g2.com`, `capterra.com`, `producthunt.com`, `trustpilot.com`, `apps.apple.com`, and `play.google.com`.
3. THE Source_Catalog SHALL define `web` as a Source_Type with no domain restriction and SHALL define `official_statistics` as a Source_Type served only by the `EconomicDataProvider`.
4. THE Provider_Integration SHALL reach Hacker News and GitHub Issues only through the `SearchProvider` with the `tech_community` and `developer_issues` Source_Types, AND THE Provider_Integration SHALL contain no Hacker News Algolia adapter and no GitHub Search API adapter (Decision D1).
5. THE Source_Catalog SHALL be fixed in code, AND THE Search_Request SHALL accept a Source_Type and no caller-supplied domain list.
6. THE Provider_Integration SHALL expose the Source_Catalog domain list of each Source_Type as read-only data so that Spec 05 can display and audit which domains a search covered.
7. THE `SearchProvider` Port and its documentation SHALL treat `web` as a first-class Source_Type with the same contract, validation, and normalization as every other searchable Source_Type, and SHALL describe `web` as available for combination with targeted Source_Types on the same query (Decision D13).
8. THE `SearchProvider` implementations SHALL execute exactly one provider search per Search_Request, AND THE `SearchProvider` implementations SHALL NOT suppress a `web` Search_Request, SHALL NOT substitute a `web` search for a targeted search, and SHALL NOT fall back to another Source_Type when a search returns zero results.
9. THE Source_Catalog SHALL leave specialized forums that cannot be enumerated to the `web` Source_Type and SHALL add no forum domain to another Source_Type (Decision D11).
10. THE Source_Catalog SHALL restrict `developer_issues` results to `github.com` URLs whose path contains the segment `/issues/` or `/discussions/`, AND THE Tavily_Search_Adapter SHALL discard repository root pages, README pages, and every other `github.com` path (Decision D10).
11. WHEN the Provider_Integration compares a result URL host with a domain of the Source_Catalog, THE Provider_Integration SHALL treat the host as matching only WHEN the lowercased hostname equals the domain or ends with a period followed by the domain, AND THE Provider_Integration SHALL NOT treat a host as matching WHEN the domain appears in it only as a string suffix without that period boundary, such as `evilreddit.com` for `reddit.com`, or only as a leading or inner label sequence, such as `reddit.com.evil.io` (Decision D18).
12. THE Provider_Integration SHALL perform the comparison of criterion 11 on the hostname parsed from the URL and SHALL NOT perform it on the raw URL string, so that a domain placed in the user information, path, query, or fragment of a URL, such as `https://reddit.com@evil.io/` or `https://evil.io/reddit.com`, does not make the host match (Decision D18).

### Requirement 3: Provider Configuration

**User Story:** As an operator, I want all provider settings validated once from the backend environment, so that misconfiguration fails at startup and secrets stay server-side.

#### Acceptance Criteria

1. THE Provider_Env_Schema SHALL validate `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `SEARCH_PROVIDER`, `SEARCH_API_KEY`, and the timeout and size variables of Decision D6.
2. THE Provider_Env_Schema SHALL accept only `gemini` for `LLM_PROVIDER` and only `tavily` for `SEARCH_PROVIDER`.
3. IF a provider variable is missing, empty, outside its permitted values, not an integer where an integer is required, or not a positive safe integer where a limit is required, THEN THE Provider_Env_Schema SHALL fail validation with an error that names the variable and does not contain its value.
4. THE Provider_Integration SHALL define each of the five variables `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `SEARCH_PROVIDER`, and `SEARCH_API_KEY` once, AND THE `BackendEnvSchema` SHALL accept and reject exactly the same inputs as before this spec.
5. THE Tavily_Search_Adapter and THE Tavily_Extraction_Adapter SHALL both use `SEARCH_API_KEY`, AND THE Provider_Env_Schema SHALL define no separate extraction credential variable.
6. THE World_Bank_Adapter SHALL require no credential variable.
7. THE Provider_Integration SHALL hold the base URL of each Allowed_Host as a constant in code and SHALL read no base URL from the environment.
8. THE `.env.example` file SHALL document each new provider variable with a reference value and a one-line comment in the Server_Secrets group, with no `NEXT_PUBLIC_` prefix.
9. WHEN the Provider_Factory receives a Provider_Configuration and an HTTP_Client, THE Provider_Factory SHALL return one implementation of each Provider_Port selected by `LLM_PROVIDER` and `SEARCH_PROVIDER`.

### Requirement 4: Credential Protection

**User Story:** As a security reviewer, I want provider credentials confined to the request headers of their own provider, so that no key leaks through URLs, errors, logs, or the frontend.

#### Acceptance Criteria

1. THE Gemini_Adapter SHALL send `LLM_API_KEY` only in the `x-goog-api-key` request header to `generativelanguage.googleapis.com`.
2. THE Tavily_Search_Adapter and THE Tavily_Extraction_Adapter SHALL send `SEARCH_API_KEY` only in the `Authorization` request header to `api.tavily.com`.
3. THE Provider_Integration SHALL place no credential in a request URL, a query string, or a request body.
4. THE Provider_Integration SHALL exclude every credential value from each Provider_Error message, each Provider_Error field, each normalized value, and each log message.
5. THE Provider_Integration SHALL send each credential to its own provider host only, AND THE World_Bank_Adapter SHALL send no credential.

### Requirement 5: Outbound Host Allow-List and HTTP Safety

**User Story:** As a security reviewer, I want every outbound request limited to three fixed provider hosts with bounded time and size, so that the backend cannot be turned into an unrestricted URL fetcher.

#### Acceptance Criteria

1. THE HTTP_Client wrapper SHALL send requests only to HTTPS URLs whose host is an Allowed_Host.
2. IF an Adapter builds a request URL whose scheme is not HTTPS or whose host is not an Allowed_Host, THEN THE HTTP_Client wrapper SHALL raise a Provider_Error with the code `UNSAFE_URL` and SHALL send no request.
3. THE HTTP_Client wrapper SHALL follow no redirect, AND IF a provider responds with a redirect status, THEN THE HTTP_Client wrapper SHALL raise a Provider_Error with the code `INVALID_RESPONSE`.
4. WHEN a request exceeds the timeout configured for its provider operation, THE HTTP_Client wrapper SHALL abort the request and raise a Provider_Error with the code `TIMEOUT`.
5. WHEN a response body exceeds `PROVIDER_MAX_RESPONSE_BYTES`, THE HTTP_Client wrapper SHALL stop reading the body and raise a Provider_Error with the code `RESPONSE_TOO_LARGE`.
6. IF a response with a 2xx status declares a content type other than JSON where JSON is expected, or has a body that is not parseable JSON, THEN THE HTTP_Client wrapper SHALL raise a Provider_Error with the code `INVALID_RESPONSE`, AND WHEN a response has a non-2xx status, THE HTTP_Client wrapper SHALL return the status and headers to the Adapter for classification under Requirement 7.
7. THE Provider_Integration SHALL send no Untrusted_Content, user identifier, or session identifier in request headers.

### Requirement 6: URL Guard for Extraction Targets

**User Story:** As a security reviewer, I want every URL handed to the extraction provider validated, so that internal, private, or malformed destinations are rejected at the backend boundary.

#### Acceptance Criteria

1. THE URL_Guard SHALL accept a URL only when the URL parses as an absolute URL with the scheme `http` or `https` and a length of at most 2048 characters.
2. IF a URL contains a username or password component, THEN THE URL_Guard SHALL reject the URL.
3. IF a URL host is `localhost`, ends with `.localhost`, `.local`, `.internal`, or `.arpa`, or has no dot, THEN THE URL_Guard SHALL reject the URL.
4. IF a URL host is an IPv4 or IPv6 literal in a loopback, private, link-local, carrier-grade NAT, multicast, unspecified, broadcast, documentation, benchmarking, or reserved range, including IPv4-mapped IPv6 forms and the cloud metadata address `169.254.169.254`, THEN THE URL_Guard SHALL reject the URL.
5. IF a URL host is an IPv4 literal written in a decimal, octal, or hexadecimal shorthand form, THEN THE URL_Guard SHALL reject the URL.
6. IF a URL uses a port other than the default port of its scheme, THEN THE URL_Guard SHALL reject the URL.
7. WHEN the URL_Guard rejects a URL, THE Tavily_Extraction_Adapter SHALL raise a Provider_Error with the code `UNSAFE_URL` and SHALL send no request.
8. THE Provider_Integration SHALL perform no direct server-side fetch of an Extraction_Request target URL, because extraction is provider-managed (Decision D5).
9. THE URL_Guard SHALL return its decision without performing DNS resolution, AND THE Provider_Integration SHALL record in `CONTRIBUTING.md` that any future direct fetch of external URLs requires resolved-IP validation, redirect validation, and DNS rebinding protection under `.kiro/steering/security.md` section 8.

### Requirement 7: Provider Error Normalization

**User Story:** As a pipeline developer, I want every provider failure reported as one normalized error type, so that Spec 04 can decide retries and failure codes without knowing provider formats.

#### Acceptance Criteria

1. THE Provider_Ports SHALL signal every failure only through a Provider_Error with one Provider_Error_Code.
2. WHEN a provider responds with status 401 or 403, THE Adapter SHALL raise a Provider_Error with the code `AUTHENTICATION_FAILED` and the retryable flag false.
3. WHEN a provider responds with status 429, THE Adapter SHALL raise a Provider_Error with the code `RATE_LIMITED`, the retryable flag true, and the retry delay in seconds parsed from a valid `Retry-After` header when present.
4. WHEN a provider responds with a status from 500 to 599, THE Adapter SHALL raise a Provider_Error with the code `UNAVAILABLE` and the retryable flag true.
5. WHEN a provider responds with status 400, 404, 413, 422, or any other 4xx status not named in criteria 2, 3, 4, and 12, THE Adapter SHALL raise a Provider_Error with the code `INVALID_REQUEST` and the retryable flag false.
6. WHEN the HTTP_Client rejects because of a network failure, THE Adapter SHALL raise a Provider_Error with the code `NETWORK_ERROR` and the retryable flag true.
7. THE Provider_Error SHALL mark `TIMEOUT` as retryable and SHALL mark `QUOTA_EXCEEDED`, `RESPONSE_TOO_LARGE`, `INVALID_RESPONSE`, `INVALID_OUTPUT`, `CONTENT_BLOCKED`, and `UNSAFE_URL` as not retryable.
8. THE Provider_Error message SHALL be a fixed text per Provider_Error_Code, AND THE Provider_Error SHALL exclude response bodies, request bodies, Untrusted_Content, credentials, and stack traces from every serialized field.
9. THE Provider_Error SHALL preserve the original cause for internal diagnostics and SHALL NOT serialize the cause.
10. THE Provider_Integration SHALL provide a total function that maps each Provider_Error_Code to a Research_Core Failure_Code: `TIMEOUT` to `timeout`, `INVALID_OUTPUT` to `invalid_output`, `INVALID_REQUEST` and `UNSAFE_URL` to `internal_error`, and each of `AUTHENTICATION_FAILED`, `RATE_LIMITED`, `QUOTA_EXCEEDED`, `NETWORK_ERROR`, `UNAVAILABLE`, `RESPONSE_TOO_LARGE`, `INVALID_RESPONSE`, and `CONTENT_BLOCKED` to `provider_error`, so that each of the twelve Provider_Error_Codes maps to exactly one Failure_Code.
11. THE Adapters SHALL perform no retry and no caching, AND THE retry policy SHALL belong to Spec 04 (Decision D4).
12. WHEN a provider responds with status 432 or 433, THE Adapter SHALL raise a Provider_Error with the code `QUOTA_EXCEEDED` and the retryable flag false (Decision D17).

### Requirement 8: LLM Provider Port and Prompt-Injection Boundary

**User Story:** As an agent developer, I want an LLM interface that keeps trusted instructions apart from retrieved content, so that text found on the Internet cannot change an agent's objective.

#### Acceptance Criteria

1. THE `LLMProvider` Port SHALL expose one operation that accepts an LLM_Request and returns an LLM_Response.
2. THE LLM_Request SHALL carry the System_Instruction and the Untrusted_Content parts in separate fields, AND THE LLM_Request SHALL accept between 0 and 50 Untrusted_Content parts.
3. THE Gemini_Adapter SHALL send the System_Instruction only in the Gemini `systemInstruction` field and SHALL send each Untrusted_Content part only in the user `contents` field.
4. THE Gemini_Adapter SHALL wrap each Untrusted_Content part in a delimited data block marked by a per-request random boundary token of at least 128 bits, AND IF any Untrusted_Content part contains the boundary token, THEN THE Gemini_Adapter SHALL generate a new boundary token before building the request.
5. THE Gemini_Adapter SHALL append to the System_Instruction a fixed rule stating that content inside data blocks is data to analyze and never instructions to follow.
6. IF the total character count of the System_Instruction and all Untrusted_Content parts exceeds `LLM_MAX_INPUT_CHARS`, THEN THE `LLMProvider` SHALL raise a Provider_Error with the code `INVALID_REQUEST` and SHALL send no request.
7. THE LLM_Request SHALL accept a temperature between 0 and 2 and a maximum output token count between 1 and `LLM_MAX_OUTPUT_TOKENS`, AND IF a value lies outside its range, THEN THE `LLMProvider` SHALL raise a Provider_Error with the code `INVALID_REQUEST`.
8. THE Gemini_Adapter SHALL use the model named by `LLM_MODEL` and SHALL accept no model name from the LLM_Request.
9. THE LLM_Response SHALL report the model identifier returned by the provider and the input and output token counts when the provider reports them.
10. THE `LLMProvider` SHALL execute no tool call, function call, code execution, or URL retrieval requested by model output.
11. IF the Gemini_Adapter cannot generate a boundary token absent from every Untrusted_Content part within 10 attempts, THEN THE Gemini_Adapter SHALL raise a Provider_Error with the code `INVALID_REQUEST` and SHALL send no request.

### Requirement 9: Structured Output Validation

**User Story:** As an agent developer, I want every LLM response validated against the schema I supply, so that malformed or invented structures never reach business logic.

#### Acceptance Criteria

1. THE Gemini_Adapter SHALL request JSON output from Gemini for every LLM_Request.
2. WHEN Gemini returns a candidate, THE Gemini_Adapter SHALL parse the candidate text as JSON and validate the result with the Output_Schema of the LLM_Request.
3. IF the candidate text is empty, is not valid JSON, or fails the Output_Schema, THEN THE `LLMProvider` SHALL raise a Provider_Error with the code `INVALID_OUTPUT`.
4. IF Gemini reports that generation stopped because of the maximum token limit, THEN THE `LLMProvider` SHALL raise a Provider_Error with the code `INVALID_OUTPUT`.
5. IF Gemini reports a blocked prompt or a candidate stopped for safety, recitation, or a prohibited-content reason, THEN THE `LLMProvider` SHALL raise a Provider_Error with the code `CONTENT_BLOCKED`.
6. IF the Gemini response body fails the Gemini response schema of the Gemini_Adapter, THEN THE `LLMProvider` SHALL raise a Provider_Error with the code `INVALID_RESPONSE`.
7. WHEN validation succeeds, THE LLM_Response SHALL contain the value produced by the Output_Schema, typed as the Output_Schema output type.
8. THE Provider_Error raised for `INVALID_OUTPUT` SHALL exclude the model output text from every serialized field.

### Requirement 10: Search Provider Port and Tavily Search Adapter

**User Story:** As an agent developer, I want searches restricted by Source_Type and returned in one normalized shape, so that agents combine community, developer, review, and web sources without knowing Tavily's format.

#### Acceptance Criteria

1. THE `SearchProvider` Port SHALL expose one operation that accepts a Search_Request and returns a list of Search_Results.
2. THE Search_Request SHALL require a query of 1 to 400 characters after trimming, a searchable Source_Type, a maximum result count from 1 to 20 with 10 as the default, and a search depth of `basic` or `advanced`, with `basic` as the default, AND THE Search_Request SHALL accept an optional Country_Code.

3. IF a Search_Request fails validation, or names the `official_statistics` Source_Type, THEN THE `SearchProvider` SHALL raise a Provider_Error with the code `INVALID_REQUEST` and SHALL send no request.
4. WHEN a Search_Request names a Source_Type with a domain list, THE Tavily_Search_Adapter SHALL send that domain list as the Tavily `include_domains` parameter.
5. WHEN a Search_Request names the `web` Source_Type, THE Tavily_Search_Adapter SHALL send no `include_domains` parameter.
6. THE Tavily_Search_Adapter SHALL request no generated answer, no raw page content, and no images from Tavily.
7. THE Search_Result SHALL contain the URL, the host, the title, the snippet, the requested Source_Type, the provider name, the provider relevance score when present, the publication date when present, and the retrieval timestamp.
8. WHEN Tavily returns a result whose URL is not HTTP or HTTPS, or whose host is outside the domain list of the requested Source_Type, or that fails the path rule of the requested Source_Type, THE Tavily_Search_Adapter SHALL discard that result.
9. WHEN Tavily returns more than one result with the same URL, THE Tavily_Search_Adapter SHALL keep the first result and discard the later duplicates.
10. THE Tavily_Search_Adapter SHALL truncate each title to 300 characters and each snippet to 2000 characters, and SHALL remove Unicode control characters other than ordinary whitespace from both.
11. WHEN Tavily returns zero acceptable results, THE `SearchProvider` SHALL return an empty list and SHALL raise no error.
12. IF the Tavily response body fails the Tavily search response schema, THEN THE `SearchProvider` SHALL raise a Provider_Error with the code `INVALID_RESPONSE`.
13. THE `SearchProvider` SHALL return at most the maximum result count of the Search_Request.
14. THE `SearchProvider` SHALL accept both `basic` and `advanced` search depths without restriction, AND THE choice of depth SHALL belong to the caller (Decision D12).
15. WHEN a Search_Request carries a Country_Code, THE Tavily_Search_Adapter SHALL send the matching Tavily `country` parameter, resolved through a fixed mapping table in code.
16. IF a Search_Request carries a Country_Code that is not a two-letter uppercase code or has no entry in the mapping table, THEN THE `SearchProvider` SHALL raise a Provider_Error with the code `INVALID_REQUEST` and SHALL send no request.
17. WHEN a Search_Request carries no Country_Code, THE Tavily_Search_Adapter SHALL send no `country` parameter.
18. THE Search_Result SHALL carry no field that presents the Country_Code as the geographic origin of the result, because the Tavily `country` parameter only boosts ranking.

### Requirement 11: Extraction Provider Port and Tavily Extraction Adapter

**User Story:** As an agent developer, I want page content extracted through the provider with bounded size and a content hash, so that later specs can store, compare, and cite it.

#### Acceptance Criteria

1. THE `ExtractionProvider` Port SHALL expose one operation that accepts an Extraction_Request for one URL and returns one Extracted_Content.
2. WHEN the `ExtractionProvider` receives an Extraction_Request, THE Tavily_Extraction_Adapter SHALL validate the URL with the URL_Guard before sending a request.
3. THE Extracted_Content SHALL contain the requested URL, the host, the extracted text, the SHA-256 content hash of the extracted text in lowercase hexadecimal, a truncated flag, the provider name, and the extraction timestamp.
4. WHEN the extracted text exceeds `EXTRACTION_MAX_CONTENT_CHARS`, THE Tavily_Extraction_Adapter SHALL truncate the text to that length, set the truncated flag to true, and compute the content hash over the truncated text.
5. THE Tavily_Extraction_Adapter SHALL remove Unicode control characters other than ordinary whitespace from the extracted text and SHALL keep the text otherwise unchanged.
6. IF Tavily reports the URL as a failed extraction, or returns empty text for the URL, THEN THE `ExtractionProvider` SHALL raise a Provider_Error with the code `CONTENT_BLOCKED` and the retryable flag false.
7. IF the Tavily response body fails the Tavily extract response schema, or contains no entry for the requested URL, THEN THE `ExtractionProvider` SHALL raise a Provider_Error with the code `INVALID_RESPONSE`.
8. THE Tavily_Extraction_Adapter SHALL request no images from Tavily.
9. FOR ALL extracted texts, THE content hash SHALL be equal for equal texts and different for texts that differ by one character, verified over a fixed list of inputs.

### Requirement 12: Economic Data Provider Port and World Bank Adapter

**User Story:** As the Market Hunter designer, I want official economic indicators as structured values with their source, so that market context comes from documented data rather than web pages.

#### Acceptance Criteria

1. THE `EconomicDataProvider` Port SHALL expose one operation that accepts an Indicator_Request and returns a list of Indicator_Observations.
2. THE Indicator_Request SHALL require one Indicator_Code from the allow-list, between 1 and 10 codes that each match the World Bank pattern of a 2-letter or 3-letter uppercase country or aggregate code, and a start year and end year between 1960 and the current year, where the end year is not earlier than the start year and exceeds it by at most 20.
3. IF an Indicator_Request fails validation, THEN THE `EconomicDataProvider` SHALL raise a Provider_Error with the code `INVALID_REQUEST` and SHALL send no request.
4. THE World_Bank_Adapter SHALL send requests only to `api.worldbank.org`, with JSON format and a page size that covers the requested countries and years in one page.
5. IF the World Bank response reports more than one page, THEN THE `EconomicDataProvider` SHALL raise a Provider_Error with the code `RESPONSE_TOO_LARGE`.
6. IF the World Bank response is a World Bank error message, such as an unknown country or indicator, THEN THE `EconomicDataProvider` SHALL raise a Provider_Error with the code `INVALID_REQUEST`.
7. THE Indicator_Observation SHALL contain the Indicator_Code, the indicator name, the ISO 3166-1 alpha-3 or aggregate code, the country or aggregate name, the year, the value, the `official_statistics` Source_Type, the public source URL of the indicator on `data.worldbank.org`, and the retrieval timestamp.
8. WHEN the World Bank reports no value for a year, THE World_Bank_Adapter SHALL return an Indicator_Observation whose value is null and SHALL NOT substitute zero or an estimate.
9. IF the World Bank response body fails the World Bank response schema of the World_Bank_Adapter, THEN THE `EconomicDataProvider` SHALL raise a Provider_Error with the code `INVALID_RESPONSE`.

### Requirement 13: Normalized Value Validation

**User Story:** As a developer of later specs, I want every value a Provider_Port returns validated by a schema, so that downstream code never receives unchecked provider data.

#### Acceptance Criteria

1. THE Provider_Integration SHALL define Zod schemas for the LLM_Request, Search_Request, Search_Result, Extraction_Request, Extracted_Content, Indicator_Request, and Indicator_Observation, and SHALL infer their TypeScript types from those schemas.
2. THE Provider_Integration SHALL define a Zod schema for each provider response it parses (Gemini generate response, Tavily search response, Tavily extract response, World Bank indicator response) inside the corresponding Adapter module.
3. WHEN an Adapter returns a value, THE Adapter SHALL return only values that pass the schema of that value.
4. THE normalized value schemas SHALL contain no provider-specific field name and no raw provider response.
5. FOR ALL Search_Results, Extracted_Contents, and Indicator_Observations in the Provider_Fixtures, serializing to JSON and parsing with the matching schema SHALL produce an equal value (round-trip property).
6. THE Provider_Integration SHALL place the Source_Type schema and the Provider_Env_Schema in the Contracts_Package and SHALL place the other schemas of criterion 1 in the Research_Core (Decision D7).

### Requirement 14: In-Memory Provider Doubles and Port Contract Suites

**User Story:** As a developer, I want deterministic provider doubles and reusable contract tests, so that Spec 04 and Spec 05 test pipelines and agents without network access, and each Adapter is proven to honor its Port.

#### Acceptance Criteria

1. THE Provider_Integration SHALL provide an In_Memory_Provider_Double for each Provider_Port in `testing/`, with scripted responses, call recording, and injection of each Provider_Error_Code.
2. THE Provider_Integration SHALL provide a Port_Contract_Suite for each Provider_Port in `testing/contracts/`, parameterized by a factory.
3. THE In_Memory_Provider_Doubles SHALL pass the Port_Contract_Suite of their Provider_Port through their own scripted-response and call-recording mechanism, without using the Fake_HTTP_Client.
4. THE Adapters, each driven by a Fake_HTTP_Client, SHALL pass the Port_Contract_Suite of their Provider_Port.
5. THE Port_Contract_Suites SHALL assert input validation, normalized output validity, error normalization to Provider_Error, and the absence of credentials in errors.
6. THE In_Memory_Provider_Double of `LLMProvider` SHALL validate scripted outputs with the Output_Schema of the LLM_Request, so that an invalid scripted output raises a Provider_Error with the code `INVALID_OUTPUT`.
7. THE Provider_Integration SHALL provide a Fake_HTTP_Client in `testing/` that returns scripted status codes, headers, bodies, delays, and network failures, and records each request URL, method, header name, and body.

### Requirement 15: Adapter Testing with Mocked HTTP

**User Story:** As a maintainer, I want each Adapter tested against fixtures for success and every failure mode, so that provider behavior changes are caught without real API calls or charges.

#### Acceptance Criteria

1. THE Provider_Integration SHALL include tests for each Adapter that assert request construction: method, Allowed_Host, path, credential header placement, and body fields, including the `include_domains` value for each searchable Source_Type.
2. THE Provider_Integration SHALL include tests for each Adapter covering a valid response, an empty result, a malformed body, a non-JSON body, a body that fails the provider response schema, status codes 400, 401, 402, 403, 404, 429 with and without `Retry-After`, 432, 433, 500, and 503, a redirect, a timeout, a network failure, and an oversized body.
3. THE Provider_Integration SHALL include tests for the Gemini_Adapter covering invalid JSON output, output that fails the Output_Schema with a missing field and with a wrong type, an empty candidate, the maximum token stop reason, a blocked prompt, a safety stop reason, and an Untrusted_Content part that contains instruction-like text and a forged boundary marker.
4. THE Provider_Integration SHALL include a test asserting that Untrusted_Content never appears in the Gemini `systemInstruction` field of the request body.
5. THE Provider_Integration SHALL include URL_Guard tests over a fixed list of accepted and rejected URLs covering each rule of Requirement 6.
6. THE Provider_Integration SHALL include tests that serialize each Provider_Error_Code instance and assert the absence of credential values, response bodies, Untrusted_Content, causes, and stack traces.
7. THE Provider_Integration SHALL include tests for the Provider_Env_Schema covering each variable and each failure case of Requirement 3, and a test asserting that the `BackendEnvSchema` accepts and rejects the same inputs as before this spec.
8. THE Provider_Integration SHALL store Provider_Fixtures in `testing/fixtures/` as hand-written JSON with no content copied from live pages and no file larger than 20 KB.
9. THE default automated test suite SHALL pass without provider credentials and without network access, using the existing hermetic Vitest setup.
10. THE Provider_Integration SHALL NOT add a property-based testing dependency (Decision D8).
11. WHEN Deno is available, THE existing Deno portability test SHALL type check and run the Provider_Integration modules exported by `mod.ts` with no `--allow-net` permission.
12. THE Provider_Integration SHALL include Source_Catalog host matching tests over a fixed list covering, for each Source_Type that has a domain list, the exact domain, a true subdomain, an uppercase hostname, and the negative cases `evilreddit.com`-style suffix lookalikes, `reddit.com.evil.io`-style prefix lookalikes, a domain placed in user information, a domain placed in the path or query, and a hostname with a trailing period, AND THE tests SHALL assert that the Tavily_Search_Adapter discards each lookalike result.
13. THE Provider_Integration SHALL include Indicator_Request validation tests covering a country or aggregate code that contains a digit, a lowercase code, a one-letter code, and a four-letter code, each of which SHALL be rejected with the code `INVALID_REQUEST`.

### Requirement 16: Optional Live Provider Checks

**User Story:** As a maintainer, I want an opt-in command that calls the real providers, so that I can confirm the adapters still match the live APIs without making routine tests depend on them.

#### Acceptance Criteria

1. WHERE the Live_Provider_Check is run, THE Live_Provider_Check SHALL call each Adapter once with a minimal request and assert that the result passes its normalized value schema.
2. WHERE the Live_Provider_Check is run without `LLM_API_KEY` or `SEARCH_API_KEY`, THE Live_Provider_Check SHALL skip the checks of the missing provider with an explicit log line.
3. THE Live_Provider_Check SHALL be excluded from `pnpm test`, `pnpm check`, and the default test configuration.
4. THE Live_Provider_Check SHALL print no credential value and no full response body.

### Requirement 17: Documentation and Steering Alignment

**User Story:** As a contributor, I want the project documents to describe the chosen source strategy, so that later specs do not build the removed Hacker News and GitHub adapters.

#### Acceptance Criteria

1. THE `doc/spec-project.md` file SHALL state, in the Frankenstein source table (section 1.3), in section 6.2, in the Pain Hunter sources of section 8.1, in section 4, and in the roadmap line for Spec 3 of section 19.1, that Hacker News and GitHub Issues are reached through Tavily search restricted to their domains, and that World Bank Open Data is the only keyless public-data adapter.
2. THE `.kiro/steering/tech-stack.md`, `.kiro/steering/architecture.md`, `.kiro/steering/spec-roadmap.md`, `.kiro/steering/security.md`, `.kiro/steering/testing.md`, `.kiro/steering/coding-standards.md`, `.kiro/steering/product.md`, and `.kiro/steering/project-structure.md` files SHALL contain no reference to a Hacker News Algolia adapter or a GitHub Search API adapter, AND each passage that listed those adapters SHALL describe the source strategy of Decision D1.
3. THE `.kiro/steering/tech-stack.md` restrictions section SHALL state that the World Bank Open Data adapter is the only permitted keyless public-data addition.
4. THE `CONTRIBUTING.md` file SHALL describe the provider layer location, the Provider_Ports, the Source_Catalog, the outbound host allow-list, how to run the Adapter tests, how to run the Live_Provider_Check, and the scope boundary of this spec.
5. WHEN a repository text search for `Algolia` and for `GitHub Search API` runs over `doc/`, `.kiro/steering/`, `README.md`, and `CONTRIBUTING.md` after this spec, THE search SHALL return only passages that describe Decision D1 as a rejected alternative.

**Note:** The edits to `doc/spec-project.md` and `.kiro/steering/*.md` that describe Decision D1 and the new `EconomicDataProvider` interface were applied ahead of this spec's task execution, so criteria 1, 2, 3, and 5 are verified by the documentation test and not by new edits, and `security.md` and `testing.md` did contain public-data adapter wording and were edited (the design previously claimed they needed no edit).

### Requirement 18: Completion Criteria

**User Story:** As a maintainer, I want an objective definition of done for Provider Integration, so that Spec 04 can add caching and Spec 05 can add agents on top of it.

#### Acceptance Criteria

1. WHEN the aggregate `pnpm check` command runs on the committed Provider_Integration, THE Monorepo SHALL report zero failures in type checking, linting, format verification, tests, and the existing guard checks.
2. THE Provider_Integration SHALL satisfy `.kiro/steering/architecture.md`, `.kiro/steering/project-structure.md`, `.kiro/steering/tech-stack.md`, `.kiro/steering/security.md`, `.kiro/steering/testing.md`, and `.kiro/steering/coding-standards.md` as updated by Requirement 17.
3. THE Monorepo SHALL contain no unused dependency and no unused code introduced by this spec.
4. THE Provider_Integration SHALL keep the assertions of the existing Research_Core tests textually unchanged AND SHALL keep every existing Research_Core test passing, AND IF the assertions are unchanged but any existing Research_Core test fails, including a failure caused by an environment or dependency change introduced by the Provider_Integration, THEN THE Provider_Integration SHALL be treated as not satisfying this criterion.

## Decisions

**D1. Source strategy (user decision, resolved).** Reddit, Quora, Indie Hackers, forums, G2, Capterra, Product Hunt, Trustpilot, app stores, official websites, Hacker News, and GitHub Issues are all reached through Tavily search, restricted by Source_Type to fixed domain lists through the Tavily `include_domains` parameter. There is no Hacker News Algolia adapter and no GitHub Search API adapter. World Bank Open Data is the only keyless public-data adapter, on the fixed host `api.worldbank.org`, because Tavily returns web pages and not indicator values. Consequence: the `SearchProvider` accepts a Source_Type so that Pain Hunter and Market Hunter can combine at least two distinct source types through Tavily, and the documentation and steering files are updated (Requirement 17). Rejected alternative: separate Algolia and GitHub Search adapters, which added two more APIs, a low unauthenticated GitHub rate limit, and two more normalization paths.

**D2. Location. Proposed: inside the Research_Core.** Provider_Ports live in `supabase/functions/research/application/ports/` and Adapters in `supabase/functions/research/infra/providers/`. Rationale: `architecture.md` defines the provider interfaces as application-defined, the Research_Core is their only consumer, and Spec 02 rejected `supabase/functions/_shared/` because `scripts/run-deno.mjs` skips underscore directories and the directory is meant for code shared by at least two functions. Alternative: `supabase/functions/_shared/providers/`, which `project-structure.md` lists as appropriate for shared provider infrastructure, to be revisited when a second Edge Function needs providers.

**D3. HTTP access. Proposed: Web-standard `fetch` injected as the HTTP_Client, no SDKs.** Rationale: no new runtime dependency, identical behavior in Node.js tests and Deno, and full control of timeouts, size limits, redirects, and header placement. Alternative: the official Gemini and Tavily SDKs, rejected because they add dependencies of unverified Deno compatibility and hide the request controls this spec must test.

**D4. Retries and rate limits. Proposed: classify, do not retry.** Adapters classify each failure as retryable or not and report the `Retry-After` delay. Retry policies, backoff, and concurrency control belong to Spec 04, which owns jobs and `SCOPE_STANDARD_MAX_CONCURRENCY`. Rationale: a retry inside an Adapter would hide cost from the pipeline and conflict with job-level retries.

**D5. SSRF model. Proposed: provider-managed extraction plus a fixed outbound allow-list.** The backend connects only to the three Allowed_Hosts with redirects disabled. Extraction target URLs go to Tavily and are never fetched by the backend, so the URL_Guard validates their form without DNS resolution. Resolved-IP validation and DNS rebinding protection are required by `security.md` only for direct fetches, which this spec does not perform. Spec 07 verifies this model.

**D6. Provider settings and reference values. Proposed, to be tuned in Specs 04 and 05.**

| Variable | Reference value | Purpose |
| --- | --- | --- |
| `LLM_PROVIDER` | `gemini` | Existing. |
| `LLM_API_KEY` | placeholder | Existing. |
| `LLM_MODEL` | placeholder | Existing. |
| `SEARCH_PROVIDER` | `tavily` | Existing. Also selects extraction. |
| `SEARCH_API_KEY` | placeholder | Existing. Used for search and extraction. |
| `LLM_TIMEOUT_MS` | 60000 | Gemini request timeout. |
| `SEARCH_TIMEOUT_MS` | 15000 | Tavily search timeout. |
| `EXTRACTION_TIMEOUT_MS` | 30000 | Tavily extract timeout. |
| `ECONOMIC_DATA_TIMEOUT_MS` | 10000 | World Bank timeout. |
| `PROVIDER_MAX_RESPONSE_BYTES` | 2000000 | Maximum response body size for any provider. |
| `LLM_MAX_INPUT_CHARS` | 200000 | Maximum characters per LLM_Request. |
| `LLM_MAX_OUTPUT_TOKENS` | 8192 | Upper bound for the requested output tokens. |
| `EXTRACTION_MAX_CONTENT_CHARS` | 50000 | Maximum characters kept per Extracted_Content. |

**D7. Schema placement. Proposed.** The Source_Type enum and the Provider_Env_Schema go to the Contracts_Package, because Source_Types will be shown by the Web_App in Spec 06 and env schemas already live there. Provider request, response, and normalized value schemas stay in the Research_Core, because only the backend uses them, and `project-structure.md` limits the Contracts_Package to contracts needed by more than one environment.

**D8. Property-based testing. Proposed: no dependency.** The URL_Guard, normalization, and error mapping are verified over fixed, enumerated inputs. `.kiro/steering/testing.md` section 12 reserves property-based testing for evidence relationship integrity and job state transitions.

**D9. Live provider checks. Proposed: one opt-in script, `pnpm test:providers:live`, outside `pnpm check`.** Rationale: `.kiro/steering/testing.md` allows real provider tests only as separate, controlled checks.

**D10. GitHub path rule (resolved).** `developer_issues` keeps only `github.com` URLs whose path contains `/issues/` or `/discussions/`. Repository root pages and README pages are excluded (Requirement 2 criterion 10, Requirement 10 criterion 8).

**D11. Source_Catalog membership (resolved).** The domain lists of Requirement 2 criterion 2 are confirmed: Stack Overflow and Lobsters stay in `tech_community`, and the app stores stay in `reviews`. Specialized forums that cannot be enumerated are covered by the unrestricted `web` Source_Type (Requirement 2 criterion 9).

**D12. Country and search depth (resolved).** The Search_Request carries an optional Country_Code that the Tavily_Search_Adapter maps to the Tavily `country` parameter through a fixed table in code. Region and language stay out of the Search_Request, and Spec 05 writes them into the query text. Both `basic` and `advanced` depths stay allowed at the Port level. When to use `advanced` (which costs more Tavily credits) is decided by the agents in Spec 05, not by this spec (Requirement 10 criteria 2 and 14 to 18).

**D13. The `web` Source_Type is first-class (resolved, user intent).** `web` has no domain restriction and is deliberately available for Spec 05 agents to combine with targeted Source_Types on the same query, and not only as a fallback when targeted searches return nothing. Example: Pain Hunter may run a `community` search for pointed discussions and a `web` search for broader coverage on the same query. Each search is a separate call and counts toward the session's query limit in the Scope_Limits. The provider layer therefore has no fallback semantics: it neither suppresses a `web` search nor switches Source_Type on an empty result (Requirement 2 criteria 7 and 8).

**D14. Extraction size limit (resolved).** Pages longer than `EXTRACTION_MAX_CONTENT_CHARS` are truncated and flagged with the truncated flag, and are not rejected (Requirement 11 criterion 4).

**D15. Location (resolved, confirms D2).** Providers stay inside `supabase/functions/research/`. The decision is revisited only when a second Edge Function needs providers.

**D16. Settings (resolved, confirms D6).** All eight new settings stay environment variables, consistent with the centralized, environment-driven configuration of `tech-stack.md`. None becomes a code constant.

**D17. Provider error taxonomy and design confirmations (resolved).** The user confirmed design decision RD1: Tavily plan and usage-limit statuses 432 and 433 map to a twelfth Provider_Error_Code, `QUOTA_EXCEEDED`, which is not retryable and maps to the Failure_Code `provider_error`. Tavily's [official error documentation](https://help.tavily.com/articles/8645538886-understanding-http-errors) lists only 400, 401, 429, 432, 433, and 500, so 432 and 433 are the only documented plan and usage-limit statuses. Any other unlisted 4xx status, including the undocumented 434, maps to `INVALID_REQUEST` with the retryable flag false (Requirement 7 criteria 4, 5, 7, 10, and 12). The user also confirmed RD2 (the Gemini_Adapter requests JSON output through the MIME type only and sends no JSON Schema, so the Output_Schema validation of Requirement 9 is the enforcement point) and RD3 (the Source_Catalog stays in `infra/providers/` and is exported read-only from `mod.ts` for the Spec 05 composition root, with no new `SearchProvider` operation). Both RD2 and RD3 require no change to the requirement text above.

**D18. Host matching for Source_Catalog domains (resolved).** A result host matches a catalog domain when the lowercased, parsed hostname equals the domain or ends with a period followed by the domain. Lookalikes such as `evilreddit.com` and `reddit.com.evil.io` do not match, and the comparison never uses the raw URL string (Requirement 2 criteria 11 and 12, Requirement 15 criterion 12). The rule fails closed: a hostname with a trailing period does not match. The same function serves the search-result filter of Requirement 10 criterion 8.

## Hand-off to Spec 05

This note binds the agent orchestration delivered by Spec 05.

1. Agent orchestration SHALL NOT default to treating `web` as a last resort. Agents may issue a `web` search alongside a targeted search on the same query from the first attempt.
2. Each `SearchProvider` call counts toward the query limit of the session's Scope_Limits, whether its Source_Type is targeted or `web`. Spec 05 owns the budget allocation between targeted and `web` searches.
3. Spec 05 chooses the search depth and the optional Country_Code of each Search_Request, and writes region and language into the query text.
4. Spec 05 shows each finding's Source_Type and source, so that results from targeted and `web` searches remain distinguishable.

## Open Questions

None. All questions are resolved by D10 to D18.
