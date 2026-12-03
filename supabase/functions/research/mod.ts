// Research Core public surface. Composition roots import from here only.
// Nothing under testing/ is exported, and no Supabase repository lives here.

// Domain
export type { ResearchConfiguration } from "./domain/configuration.ts";
export type { FailureCode, FailureRecord } from "./domain/failure.ts";
export { FAILURE_CODES } from "./domain/failure.ts";
export type { Owner } from "./domain/owner.ts";
export { sameOwner } from "./domain/owner.ts";
export type { Principal } from "./domain/principal.ts";
export type { ResearchSession, ResearchSessionSnapshot } from "./domain/research-session.ts";
export {
  assertFailureInvariant,
  createResearchSession,
  restoreResearchSession,
} from "./domain/research-session.ts";
export type { TransitionOutcome, TransitionResult } from "./domain/lifecycle.ts";
export {
  ACTIVE_STATUS_COUNT,
  canFail,
  fail,
  isActiveStatus,
  isTerminalStatus,
  nextAdvanceStatus,
  RESEARCH_STAGES,
  transition,
} from "./domain/lifecycle.ts";

// Application: errors, mapper, view mapper, settings
export type { ErrorCode } from "./application/errors.ts";
export { ApplicationError, ERROR_CODES, errorMapper, SAFE_MESSAGES } from "./application/errors.ts";
export { toSessionView } from "./application/session-view.ts";
export type { ResearchCoreSettings } from "./application/settings.ts";
export { toResearchCoreSettings } from "./application/settings.ts";

// Application: ports (types only)
export type {
  AnonymousSessionRecord,
  AnonymousSessionRepository,
} from "./application/ports/anonymous-session-repository.ts";
export type { Clock } from "./application/ports/clock.ts";
export type { CredentialGenerator } from "./application/ports/credential-generator.ts";
export type { CredentialHasher } from "./application/ports/credential-hasher.ts";
export type { IdGenerator } from "./application/ports/id-generator.ts";
export type {
  ConditionalResult,
  ResearchSessionRepository,
} from "./application/ports/research-session-repository.ts";
export type {
  ScopeLimits,
  ScopeLimitsProvider,
} from "./application/ports/scope-limits-provider.ts";
export type { ResearchStage, StageScheduler } from "./application/ports/stage-scheduler.ts";

// Application: use case factories
export type {
  AdvanceOutcome,
  AdvanceResearchSessionDeps,
} from "./application/use-cases/advance-research-session.ts";
export { makeAdvanceResearchSession } from "./application/use-cases/advance-research-session.ts";
export type {
  CreateResearchSessionDeps,
  CreateResearchSessionResult,
} from "./application/use-cases/create-research-session.ts";
export { makeCreateResearchSession } from "./application/use-cases/create-research-session.ts";
export type {
  FailOutcome,
  FailResearchSessionDeps,
} from "./application/use-cases/fail-research-session.ts";
export { makeFailResearchSession } from "./application/use-cases/fail-research-session.ts";
export type { GetResearchStatusDeps } from "./application/use-cases/get-research-status.ts";
export { makeGetResearchStatus } from "./application/use-cases/get-research-status.ts";
export type { SaveResearchSessionDeps } from "./application/use-cases/save-research-session.ts";
export { makeSaveResearchSession } from "./application/use-cases/save-research-session.ts";

// Infrastructure defaults
export { cryptoCredentialGenerator } from "./infra/crypto-credential-generator.ts";
export { cryptoIdGenerator } from "./infra/crypto-id-generator.ts";
export { makeStaticScopeLimitsProvider } from "./infra/static-scope-limits-provider.ts";
export { subtleCredentialHasher } from "./infra/subtle-credential-hasher.ts";
export { systemClock } from "./infra/system-clock.ts";

// Provider integration: ports, errors, configuration, factory. Adapters are reachable only through the factory.
export {
  INDICATOR_CODES,
  IndicatorCodeSchema,
  IndicatorObservationSchema,
  IndicatorRequestSchema,
} from "./application/ports/economic-data-provider.ts";
export type {
  EconomicDataProvider,
  IndicatorCode,
  IndicatorObservation,
  IndicatorRequest,
} from "./application/ports/economic-data-provider.ts";
export {
  ExtractedContentSchema,
  ExtractionRequestSchema,
} from "./application/ports/extraction-provider.ts";
export type {
  ExtractedContent,
  ExtractionProvider,
  ExtractionRequest,
} from "./application/ports/extraction-provider.ts";
export { LLMRequestFieldsSchema } from "./application/ports/llm-provider.ts";
export type { LLMProvider, LLMRequest, LLMResponse } from "./application/ports/llm-provider.ts";
export {
  SEARCHABLE_SOURCE_TYPES,
  SearchRequestSchema,
  SearchResultSchema,
} from "./application/ports/search-provider.ts";
export type {
  SearchProvider,
  SearchRequest,
  SearchResult,
} from "./application/ports/search-provider.ts";
export {
  PROVIDER_ERROR_CODES,
  ProviderError,
  providerErrorToFailureCode,
} from "./application/provider-error.ts";
export type { ProviderErrorCode } from "./application/provider-error.ts";
export { toProviderConfiguration } from "./application/provider-settings.ts";
export type { ProviderConfiguration } from "./application/provider-settings.ts";
export { TAVILY_COUNTRY_BY_CODE } from "./infra/providers/country-codes.ts";
export { ALLOWED_HOSTS, createGuardedHttpClient } from "./infra/providers/http-client.ts";
export type { HttpClient } from "./infra/providers/http-client.ts";
export { makeProviderFactory } from "./infra/providers/provider-factory.ts";
export type { ProviderFactoryResult } from "./infra/providers/provider-factory.ts";
export { SOURCE_CATALOG } from "./infra/providers/source-catalog.ts";
export type { SearchableSourceType, SourceCatalogEntry } from "./infra/providers/source-catalog.ts";
export { isAcceptableExtractionUrl } from "./infra/providers/url-guard.ts";
