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
// Research Pipeline: domain
export {
  applyJobEvent,
  canTransition,
  isTerminalJobState,
  JOB_STATES,
} from "./domain/job-lifecycle.ts";
export type { JobEvent, JobSnapshot, JobState } from "./domain/job-lifecycle.ts";
export { canonicalizeUrl } from "./domain/url-canonicalizer.ts";
export type { CanonicalizeResult } from "./domain/url-canonicalizer.ts";
// Research Pipeline: ports (types only)
export type {
  AgentRunRepository,
  FinishAgentRunInput,
  StartAgentRunInput,
} from "./application/ports/agent-run-repository.ts";
export type {
  CacheDailyMetric,
  CacheEntry,
  CacheInvalidation,
  CacheInvalidationCounts,
  CacheKind,
  CacheKindStats,
  CacheMetricEvent,
  CacheProvenance,
  CacheProvider,
} from "./application/ports/cache-provider.ts";
export type { JobRepository, JobSummary } from "./application/ports/job-repository.ts";
export type {
  ProgressPublisher,
  ProgressReporter,
  ProgressState,
  ProgressStateReader,
} from "./application/ports/progress-reporter.ts";
export type { PoolSource, ResearchPool } from "./application/ports/research-pool.ts";
export type {
  StageQueueGateway,
  StageQueueMessage,
} from "./application/ports/stage-queue-gateway.ts";
export type {
  AnalysisDescriptor,
  StageAbortSignal,
  StageAnalyze,
  StageContext,
  StageHandler,
  StageOutcome,
  StageServices,
} from "./application/ports/stage-handler.ts";
export type { StageAgentType } from "./application/ports/stage-scheduler.ts";
// Research Pipeline: application factories
export { BudgetExceededError, makeBudgetEnforcer } from "./application/budget-enforcer.ts";
export type { BudgetEnforcer } from "./application/budget-enforcer.ts";
export { CACHE_CATEGORIES } from "./application/cache/cache-category.ts";
export type { CacheCategory } from "./application/cache/cache-category.ts";
export {
  buildAnalysisCacheKey,
  buildExtractionCacheKey,
  buildSearchCacheKey,
} from "./application/cache/cache-key.ts";
export { CacheWaitTimeoutError, makeCacheManager } from "./application/cache/cache-manager.ts";
export type { CacheManager } from "./application/cache/cache-manager.ts";
export { makeConcurrencyLimiter } from "./application/concurrency-limiter.ts";
export { makeAnalysisFacade } from "./application/facades/analysis-facade.ts";
export { makeEconomicDataFacade } from "./application/facades/economic-data-facade.ts";
export { makeExtractionFacade } from "./application/facades/extraction-facade.ts";
export { makeSearchFacade } from "./application/facades/search-facade.ts";
export { makeHandlerRegistry } from "./application/handler-registry.ts";
export type { HandlerRegistry } from "./application/handler-registry.ts";
export { toPipelineSettings } from "./application/pipeline-settings.ts";
export type { PipelineSettings } from "./application/pipeline-settings.ts";
export { makeRunRecoverySweep } from "./application/use-cases/run-recovery-sweep.ts";
export type { RecoverySweepCounts } from "./application/use-cases/run-recovery-sweep.ts";
export { makeRunStageJob } from "./application/use-cases/run-stage-job.ts";
export type { RunStageJobInput, RunStageJobResult } from "./application/use-cases/run-stage-job.ts";
// Research Pipeline: composition root and internal-secret check
export { isInternalSecretValid } from "./infra/internal-secret.ts";
export { makePipelineComposition, PROVIDER_CONFIG_VERSION } from "./infra/pipeline-composition.ts";
export type {
  PipelineComposition,
  PipelineCompositionOptions,
  PipelineLogEntry,
  PipelineUseCases,
} from "./infra/pipeline-composition.ts";
// Results read routes: composition root
export { makeResultsComposition } from "./infra/results-composition.ts";
export type { ResultsComposition, ResultsCompositionOptions } from "./infra/results-composition.ts";
// Evidence and Opportunities: ports, schemas, handler factories, and types. Nothing from testing/.
export type { AgentRunDetails, AgentRunRecorder } from "./application/ports/agent-run-recorder.ts";
export type { CheckpointStore, StageCheckpoint } from "./application/ports/checkpoint-store.ts";
export {
  AuditBatchSchema,
  ClaimInputSchema,
  EvidenceInputSchema,
} from "./application/ports/evidence-store.ts";
export type {
  AuditBatch,
  AuditSourceRow,
  ClaimAuditRow,
  ClaimInput,
  EvidenceInput,
  EvidenceStore,
} from "./application/ports/evidence-store.ts";
export {
  AudienceUnitSchema,
  CompetitorUnitSchema,
  MarketContextUnitSchema,
  MarketGapUnitSchema,
  OpportunityAuditUnitSchema,
  OpportunityUnitSchema,
  PainPointUnitSchema,
  ScoresUnitSchema,
  ValidationUnitSchema,
} from "./application/ports/findings-store.ts";
export type {
  AudienceUnit,
  CompetitorUnit,
  FindingsSnapshot,
  FindingsStore,
  LimitationRecord,
  MarketContextUnit,
  MarketGapUnit,
  OpportunityAuditUnit,
  OpportunityUnit,
  PainPointUnit,
  ScoresUnit,
  ValidationUnit,
} from "./application/ports/findings-store.ts";
export type { ResultsReader } from "./application/ports/results-reader.ts";
export { AgentSettingsError, toAgentSettings } from "./application/agents/agent-settings.ts";
export type { AgentSettings } from "./application/agents/agent-settings.ts";
export {
  CheckpointCorruptError,
  InvariantViolationError,
  PersistenceError,
  StageCheckpointSchema,
} from "./application/agents/shared/checkpoint-schemas.ts";
export { computeAllotments } from "./domain/evidence/stage-allotment.ts";
export type { Allotment } from "./domain/evidence/stage-allotment.ts";
export { makeAgentHandlers } from "./application/agents/agent-handlers.ts";
export type { AgentHandlerDeps } from "./application/agents/agent-handlers.ts";
export { makeAudienceResearchHandler } from "./application/agents/pain-hunter/audience-research.ts";
export type { AudienceResearchPorts } from "./application/agents/pain-hunter/audience-research.ts";
export { makePainDiscoveryHandler } from "./application/agents/pain-hunter/pain-discovery.ts";
export type { PainDiscoveryDeps } from "./application/agents/pain-hunter/pain-discovery.ts";
export { makePainValidationHandler } from "./application/agents/pain-hunter/pain-validation.ts";
export type { PainValidationDeps } from "./application/agents/pain-hunter/pain-validation.ts";
export { makeMarketResearchHandler } from "./application/agents/market-hunter/market-research.ts";
export type { MarketResearchPorts } from "./application/agents/market-hunter/market-research.ts";
export { makeMarketGapAnalysisHandler } from "./application/agents/market-hunter/market-gap-analysis.ts";
export type { MarketGapAnalysisPorts } from "./application/agents/market-hunter/market-gap-analysis.ts";
export { makeOpportunityGenerationHandler } from "./application/agents/opportunity-architect/opportunity-generation.ts";
export type { OpportunityGenerationPorts } from "./application/agents/opportunity-architect/opportunity-generation.ts";
export { makeOpportunityEvaluationHandler } from "./application/agents/opportunity-architect/opportunity-evaluation.ts";
export type { OpportunityEvaluationPorts } from "./application/agents/opportunity-architect/opportunity-evaluation.ts";
export { makeEvidenceAuditHandler } from "./application/agents/evidence-auditor/evidence-audit.ts";
export type { EvidenceAuditPorts } from "./application/agents/evidence-auditor/audit-phase.ts";
export {
  AudienceOutputSchema,
  DiscoveryOutputSchema,
  ValidationOutputSchema,
} from "./application/agents/pain-hunter/schemas.ts";
export {
  CompetitorsOutputSchema,
  MarketGapsOutputSchema,
} from "./application/agents/market-hunter/schemas.ts";
export {
  OpportunityEvaluationOutputSchema,
  OpportunityGenerationOutputSchema,
} from "./application/agents/opportunity-architect/schemas.ts";
export { ClaimJudgmentsOutputSchema } from "./application/agents/evidence-auditor/schemas.ts";
// Application: export and library ports (types only), settings, use-case factories, owner resolver, cursor
export { EXPORT_KINDS } from "./application/ports/export-limiter.ts";
export type {
  ExportKind,
  ExportLimiter,
  ExportUsageDecision,
  ExportUsageRequest,
} from "./application/ports/export-limiter.ts";
export type {
  LibraryPosition,
  LibraryQuery,
  LibraryRows,
  ResearchLibraryReader,
} from "./application/ports/research-library-reader.ts";
export {
  EXPORT_MAX_BYTES_CEILING,
  toApplicationSettings,
} from "./application/application-settings.ts";
export type { ApplicationSettings } from "./application/application-settings.ts";
export { makeExportOwnerResolver } from "./application/export-owner.ts";
export type { ExportOwnerResolverDeps } from "./application/export-owner.ts";
export { decodeLibraryCursor, encodeLibraryCursor } from "./application/library-cursor.ts";
export {
  ExportLimitExceededError,
  makeExportOpportunity,
} from "./application/use-cases/export-opportunity.ts";
export type {
  ExportDocument,
  ExportOpportunity,
  ExportOpportunityDeps,
} from "./application/use-cases/export-opportunity.ts";
export { makeListResearchLibrary } from "./application/use-cases/list-research-library.ts";
export type {
  ListResearchLibraryDeps,
  ListResearchLibraryInput,
} from "./application/use-cases/list-research-library.ts";
export { opportunitySlug } from "./domain/export/opportunity-slug.ts";
// Application routes: composition root
export { makeApplicationComposition } from "./infra/application-composition.ts";
export type {
  ApplicationComposition,
  ApplicationCompositionOptions,
} from "./infra/application-composition.ts";
