# Problem Hunter — Testing Guidelines

## 1\. Testing Philosophy

Problem Hunter must maintain a reliable and verifiable testing strategy throughout development.

Testing must prioritize:

- Business logic correctness.
- Architectural boundaries.
- Data integrity.
- Evidence traceability.
- Provider reliability.
- Cache correctness.
- Job execution reliability.
- Security.
- Regression prevention.

Tests must provide meaningful confidence without introducing unnecessary complexity.

**Core principle: Test critical behavior, important boundaries, and failure scenarios.**

## 2\. Testing Principles

All tests must follow these principles:

- Tests must be deterministic.
- Tests must be independently executable whenever practical.
- Tests must not depend on production services.
- External dependencies must be isolated.
- Test data must be controlled.
- Assertions must verify observable behavior.
- Tests must cover expected failures.
- Tests must remain maintainable.
- Avoid duplicated test coverage without additional value.

Prefer testing behavior over implementation details.

## 3\. Testing Levels

Problem Hunter will use four primary testing levels.

### 3.1 Unit Tests

Unit tests verify isolated business rules and application logic.

Priority areas:

- Domain rules.
- Research configuration validation.
- Opportunity evaluation.
- Evidence classification.
- Claim validation.
- Cache key generation.
- Cache expiration policies.
- Retry policies.
- Job state transitions.
- Input normalization.

Unit tests must be fast and independent of external infrastructure.

### 3.2 Integration Tests

Integration tests verify interactions between application components and infrastructure.

Priority areas:

- Repository implementations.
- PostgreSQL persistence.
- Cache operations.
- Queue interactions.
- Provider adapters.
- Database transactions.
- RLS policies.
- Job processing.
- Evidence relationships.

Use local or isolated test infrastructure where practical.

External providers must be mocked or replaced with controlled test implementations.

### 3.3 Contract Tests

Contract tests verify that components respect their defined interfaces and data structures.

Priority areas:

- API request and response schemas.
- Shared Zod contracts.
- Provider response normalization, including the World Bank public-data adapter and the source-type filtering of Tavily search results.
- Agent input and output schemas.
- Database persistence boundaries.
- Frontend and backend communication.
- Kiro Spec Export output (`requirements.md`, `design.md`, `tasks.md`) validated against its Zod schema.

AI-generated outputs must always be validated against their expected schemas.

### 3.4 End-to-End Tests

End-to-end tests verify important user workflows across the application.

Priority workflows:

- Starting anonymous research.
- Configuring a research session.
- Monitoring research progress.
- Exploring discovered problems.
- Reviewing supporting evidence.
- Submitting the Discover a Problem form (required region, audience, and languages, optional industry).
- Exploring competitors and opportunities.
- Opening an opportunity with "See more" and reaching its sources.
- Saving an opportunity by registering or downloading the opportunity file.
- Generating product specifications.
- Exporting an opportunity as a Kiro spec.
- Registering and saving existing research.

E2E tests should focus on critical user journeys rather than every possible interface interaction.

Implementation: `e2e/` holds Playwright journeys that run the real Next.js production build against a fake backend (`e2e/fake-backend/`), so they need no Supabase project or provider credentials. The journeys are research without registration through all eight stages, opportunity and specification with both exports (including a denied export), registration and save with and without email confirmation, first paint and theme persistence, keyboard-only navigation, and a scan of the build output for server secrets. The suite records browser requests and fails if any goes to a host other than the web origin and the Supabase origin, or directly to an Edge Function. Run it with `pnpm test:e2e` after `pnpm exec playwright install chromium`. CI runs it after `pnpm check`.

## 4\. Domain and Business Logic Testing

Domain logic must be testable without Next.js, Supabase, Gemini, or Tavily.

Tests must verify:

- Valid domain state transitions.
- Business invariants.
- Evidence relationships.
- Claim classification.
- Opportunity evaluation rules.
- Research lifecycle rules.
- Invalid business operations.

Business rules must not depend on external services during unit testing.

## 5\. AI Agent Testing

AI agents require additional validation because their outputs may vary.

Testing must cover:

- Valid structured responses.
- Invalid JSON responses.
- Missing required fields.
- Incorrect data types.
- Unsupported claims.
- Missing evidence references.
- Duplicate findings.
- Contradictory information.
- Empty responses.
- Provider failures.
- Prompt version compatibility.

Use deterministic fixtures and mocked LLM responses for automated tests.

Do not require real Gemini API calls for every test execution.

Real provider tests may be executed separately as controlled integration checks.

### Agent-Specific Testing

Pain Hunter:

- Combines at least two distinct source types when available.
- Identifies problems from supplied evidence.
- Preserves supporting evidence references.
- Does not invent testimonials.
- Distinguishes observations from assumptions.

Market Hunter:

- Combines at least two distinct source types when available.
- Associates competitors with relevant problems.
- Preserves source references.
- Distinguishes documented pricing from unavailable information.

Opportunity Architect:

- Generates opportunities from existing research findings.
- Preserves relationships with problems and claims.
- Separates documented facts from hypotheses.

Evidence Auditor:

- Identifies unsupported claims.
- Detects contradictory evidence.
- Distinguishes verification statuses.
- Does not classify inaccessible sources as verified.

## 6\. Provider Testing

External providers must be tested independently from business logic.

Provider adapter tests must verify:

- Request construction.
- Response normalization.
- Runtime validation.
- Authentication failure handling.
- Rate limit handling.
- Timeout handling.
- Network errors.
- Malformed responses.
- Unexpected provider behavior.

Use mocked HTTP responses or controlled provider implementations.

Do not make automated test suites dependent on external API availability.

## 7\. Cache Testing

The cache is a critical cost optimization component.

Tests must verify:

- Cache key consistency.
- Cache key separation for incompatible parameters.
- Valid cache hits.
- Cache misses.
- TTL expiration.
- Manual invalidation.
- Incomplete response rejection.
- Failed response handling.
- Cache reuse statistics.
- AI analysis version compatibility.
- Content hash changes.
- Expiration by category.
- Complete AI analyses are not shared automatically between users.

### Request Deduplication

Concurrency tests must verify:

- Identical simultaneous requests do not perform duplicate external operations.
- Waiting requests receive the completed result.
- Failed operations release their locks.
- Expired locks can be recovered.
- Concurrent updates do not corrupt cache state.

Cache invalidation must never delete evidence records.

## 8\. Research Pipeline Testing

The Research Engine must be tested across individual stages and complete workflows.

Tests must verify:

- Correct stage ordering.
- Valid stage transitions.
- Intermediate result persistence.
- Job status updates.
- Retry behavior.
- Failure propagation.
- Interrupted execution recovery.
- Idempotent processing.
- Duplicate job prevention.
- Completion only after required persistence succeeds.

A failed stage must not silently mark the research session as completed.

## 9\. Database Testing

Database tests must verify:

- Schema constraints.
- Foreign key relationships.
- Unique constraints.
- Transaction behavior.
- Data integrity.
- Migration correctness.
- RLS policies.
- Ownership restrictions.
- Anonymous session isolation.

Security tests must explicitly verify that users cannot access another user's research.

Use isolated test data and reset the database between relevant test scenarios.

## 10\. Security Testing

Security testing must cover the main attack surfaces.

Priority scenarios:

- Unauthorized research access.
- Anonymous session credential misuse.
- Privilege escalation.
- RLS policy bypass attempts.
- Invalid input.
- SQL injection attempts.
- SSRF protection.
- Malicious redirect destinations.
- Prompt injection attempts.
- Secret exposure.
- Excessive request execution.
- Unauthorized export access.
- Rendering of malicious source content and unsafe link schemes.
- Unauthorized cache administration access.
- Malicious queue messages.

Negative tests must verify that prohibited operations are rejected.

Security tests must not rely exclusively on frontend restrictions.

## 11\. Reliability and Failure Testing

The system must be tested under expected failure conditions.

Scenarios include:

- Tavily unavailable.
- World Bank Open Data unavailable or rate limited.
- Gemini unavailable.
- Provider rate limits.
- Database connection failures.
- Queue processing failures.
- Network timeouts.
- Invalid AI responses.
- Duplicate job delivery.
- Interrupted research execution.
- Cache lock expiration.
- Partial persistence failures.

Tests must verify that the system fails safely and preserves previously committed valid data.

## 12\. Property-Based Testing

Property-based testing is applied only to two areas where broad input spaces make it worthwhile:

- Evidence relationship integrity.
- Job state transition invariants.

Other areas (cache keys, URL normalization, configuration validation, score boundaries) use conventional unit tests.

Do not extend property-based testing to other areas without a concrete need.

Implementation: the two property tests are `supabase/functions/research/testing/evidence-integrity.property.test.ts` and `supabase/functions/research/domain/job-lifecycle.property.test.ts`, using `fast-check`, which is declared only in the root `package.json`. `scripts/check-secrets.test.ts` fails if any other manifest declares a property-based testing package.

## 13\. Test Data and Fixtures

Tests must use controlled and reproducible data.

Maintain reusable fixtures for:

- Research sessions.
- Sources.
- Evidence records.
- Claims.
- Pain points.
- Competitors.
- Business opportunities.
- Agent responses.
- Provider responses, including public-data API responses.
- Queue messages.
- Kiro spec exports.

Fixtures must represent realistic scenarios without depending on live Internet content.

Avoid oversized fixtures and duplicated test datasets.

## 14\. Test Environment

Tests must execute in an environment separated from production.

Requirements:

- Never execute destructive tests against production.
- Use dedicated test credentials.
- Keep test secrets outside source control.
- Isolate database records.
- Avoid real provider charges during routine tests.
- Document required local services.
- Ensure tests can be reproduced by contributors.

External provider credentials must be optional for the default automated test suite.

## 15\. Code Quality and Continuous Validation

Changes must pass the relevant quality checks before integration.

The project should validate:

- TypeScript compilation.
- Linting.
- Formatting.
- Unit tests.
- Integration tests.
- Contract tests.
- Database migration consistency.

Critical workflows must receive additional testing before release.

Kiro Hooks automate validation steps during development: `quality-on-save.json` runs `pnpm check:changed` after the agent saves a TypeScript file, and the Supabase drift guard hooks compare the hosted project with the repository (see `project-structure.md`). `pnpm check` runs type checking, linting, formatting, unit and contract tests, database tests, migration safety, the hook guard, the secret scan, and the schema drift check. `.github/workflows/ci.yml` runs `pnpm check` and `pnpm test:e2e` on pushes to `main` and on pull requests.

Hooks must execute relevant checks without introducing unnecessary delays into every interaction.

## 16\. Testing Organization

Tests should remain close to their corresponding implementation when appropriate.

Use the existing monorepo structure to organize tests.

Prefer:

- Unit tests alongside their corresponding modules.
- Integration tests around infrastructure boundaries.
- Shared fixtures only when genuinely reusable.
- E2E tests in a dedicated location.

Tooling in the implemented repository:

- `pnpm test` runs Vitest (Node: contracts, web, scripts, and the Edge Function modules) and then `deno test` for Deno-native tests. `vitest.setup.mjs` removes provider and database credentials from the environment and blocks network access, so the default suite cannot call a provider.
- `pnpm test:db` runs `supabase/tests/db/` against the local database. It refuses any target that is not local or isolated, and `DB_TESTS_REQUIRED=1` turns a skipped database test into a failure.
- `pnpm test:providers:live` is the opt-in check against the real providers. It is excluded from `pnpm test` and `pnpm check`.
- Every port implementation runs the same contract suite as its in-memory double (`testing/contracts/`).

Do not create a separate test package for every application module.

Avoid duplicating test configuration across workspace packages.

## 17\. Definition of Done

A feature is considered complete when:

1. Its expected behavior is implemented.
2. Relevant inputs are validated.
3. Critical business rules have automated coverage.
4. Important failure scenarios are handled.
5. Architectural boundaries are respected.
6. Security requirements are verified where applicable.
7. Type checking and linting pass.
8. Relevant automated tests pass.
9. Documentation is updated when necessary.

Not every change requires every testing level.

Testing depth must be proportional to the risk and importance of the functionality.

## 18\. Final Testing Principle

Problem Hunter must be reliable not only when everything works correctly, but also when providers fail, AI responses are invalid, jobs are interrupted, concurrent operations occur, and users attempt unauthorized actions.

**Final principle: Confidence comes from testing both expected behavior and the conditions under which the system must safely fail.**