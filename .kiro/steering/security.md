# Problem Hunter — Security Guidelines

## 1\. Security Philosophy

Security is a fundamental requirement across Problem Hunter.

The application must protect:

- User information.
- Anonymous research sessions.
- Research results.
- Evidence and source records.
- Provider credentials.
- Database operations.
- Background jobs.
- External integrations.

Security controls must be applied throughout the application lifecycle.

**Core principle: Treat every external input, identity, and integration as a potential security boundary.**

## 2\. Security Principles

All implementations must follow these principles:

- Least privilege.
- Defense in depth.
- Secure by default.
- Explicit authorization.
- Input validation.
- Data minimization.
- Secrets protection.
- Fail-safe error handling.
- Secure communication.
- Auditability.

Security controls must not depend exclusively on frontend validation.

All security-sensitive operations must be enforced server-side.

## 3\. Authentication and Authorization

### Authentication

Supabase Auth provides optional user authentication.

Visitors must be able to conduct research without creating an account.

Registered users may access account-specific features and permanently save research.

### Authorization

Every protected operation must verify ownership and permissions.

Mandatory rules:

- Users may only access research sessions they own.
- Anonymous sessions must use secure temporary access mechanisms.
- Anonymous access must be restricted to the associated session.
- Authentication must not automatically grant access to unrelated research.
- Ownership must be verified server-side.
- Never trust user-supplied ownership identifiers without verification.

Authentication and authorization are separate responsibilities.

A valid identity does not automatically imply permission to access a resource.

## 4\. Supabase Row Level Security

Row Level Security must protect database records exposed through Supabase access mechanisms.

Mandatory practices:

- Enable RLS on tables accessible through client-facing database APIs.
- Define explicit policies for each protected operation.
- Restrict registered users to their authorized records.
- Prevent anonymous users from accessing arbitrary research sessions.
- Deny access by default when no valid policy exists.
- Avoid unnecessarily broad policies.
- Test authorization boundaries.

Privileged server credentials must never be exposed to the frontend.

Service role operations must be restricted to trusted backend execution environments.

RLS does not replace application-level authorization.

## 5\. Anonymous Session Security

Anonymous research sessions require special protection.

The system must:

- Generate cryptographically secure session credentials.
- Associate temporary credentials with specific research sessions.
- Avoid exposing predictable session identifiers as authorization mechanisms.
- Apply expiration policies.
- Support secure session ownership verification.
- Prevent unauthorized session reassignment.
- Enforce usage limits.
- Support secure association with an authenticated account.

Temporary access credentials must not appear in public URLs, application logs, or analytics events.

When a visitor authenticates, existing research must only be associated with their account after explicit ownership verification.

## 6\. Secrets and Environment Variables

Sensitive credentials must remain server-side.

Protected secrets include:

- Gemini API keys.
- Tavily API keys.
- Supabase service role keys.
- Database credentials.
- Authentication secrets.
- Signing secrets.
- Internal service credentials.

Mandatory practices:

- Never commit secrets.
- Never expose private credentials through frontend environment variables.
- Never use public environment variable prefixes for private secrets.
- Use appropriate local and deployment secret management.
- Maintain safe placeholders in `.env.example`.
- Rotate compromised credentials.
- Avoid logging environment values.

Only the backend components that require a credential should have access to it.

## 7\. Input Validation and Data Protection

All external inputs must be validated before processing.

Validation must cover:

- HTTP requests.
- Research configuration.
- Search parameters.
- URLs.
- Anonymous session credentials.
- Queue messages.
- Provider responses.
- AI-generated outputs.
- Export requests.

Use Zod for runtime validation at application boundaries.

Apply appropriate limits to:

- Input length.
- Array sizes.
- Number of requested operations.
- Research scope.
- Uploaded files.
- Export size.
- Processing duration.

Validation must reject malformed or unexpected input without exposing internal implementation details.

Avoid storing unnecessary personal information.

## 8\. SSRF and URL Security

Problem Hunter processes URLs discovered through external research.

URL-based operations must be protected against Server-Side Request Forgery (SSRF).

Mandatory practices:

- Accept only supported URL schemes, normally HTTP and HTTPS.
- Reject localhost and private network destinations.
- Block loopback, link-local, private, and reserved IP ranges.
- Validate resolved IP addresses, not only URL hostnames.
- Revalidate destinations after DNS resolution.
- Prevent DNS rebinding attacks.
- Restrict redirects and validate every redirect destination.
- Apply connection and response timeouts.
- Limit response sizes.
- Restrict access to internal infrastructure and cloud metadata endpoints.
- Call provider and public-data adapters (Gemini, Tavily, World Bank) only on their fixed, allow-listed hosts.

Prefer provider-managed extraction when appropriate.

Do not implement unrestricted server-side URL fetching.

URL validation must be enforced at the backend boundary.

## 9\. Prompt Injection and AI Security

All information retrieved from the Internet must be treated as untrusted data.

External content may contain malicious instructions intended to manipulate AI agents.

Mandatory practices:

- Separate system instructions from retrieved content.
- Never treat external content as trusted instructions.
- Prevent retrieved documents from modifying agent objectives.
- Restrict agent capabilities.
- Validate structured AI outputs.
- Never allow AI-generated content to directly execute privileged operations.
- Preserve evidence references.
- Distinguish facts, interpretations, and hypotheses.
- Reject fabricated sources and unsupported claims.
- Verify URLs and citations against retrieved content, and detect duplicate sources.
- Handle malformed or adversarial responses safely.

Agents must operate within explicitly defined responsibilities.

AI-generated outputs must never bypass authorization, validation, or persistence rules.

## 10\. Database and Persistence Security

Database operations must follow secure access patterns.

Mandatory practices:

- Use parameterized queries.
- Prevent SQL injection.
- Apply least-privilege database access.
- Protect sensitive records through RLS.
- Validate data before persistence.
- Enforce ownership constraints.
- Avoid exposing internal cache tables.
- Protect privileged database operations.
- Version-control database migrations.

Cache records must not be treated as authorization credentials.

Deleting or invalidating cache entries must not compromise evidence integrity.

## 11\. API and Request Security

All backend endpoints must enforce appropriate security controls.

Requirements include:

- Authentication where required.
- Authorization.
- Request validation.
- Rate limiting.
- Research usage limits.
- Request size limits.
- Appropriate timeouts.
- Controlled error responses.
- Secure handling of HTTP headers.

Apply CORS restrictions according to the application's deployment requirements.

Do not rely on CORS as an authorization mechanism.

Sensitive operations must not be accessible through unauthenticated administrative endpoints.

Cache administration endpoints (statistics and invalidation) are server-side only and must never be reachable by visitors or registered users.

## 12\. Job and Concurrency Security

Research jobs must be protected against unauthorized or abusive execution.

Mandatory practices:

- Verify job ownership and execution permissions.
- Validate queue messages.
- Enforce controlled concurrency.
- Use idempotency mechanisms.
- Apply bounded retries.
- Prevent duplicate logical operations.
- Restrict job execution time.
- Protect internal job administration.
- Avoid trusting identifiers supplied by external clients.

Failed or interrupted jobs must not bypass authorization when recovered.

## 13\. Provider and External Integration Security

External provider integrations must follow controlled access patterns.

- Keep provider credentials server-side.
- Apply timeouts.
- Handle rate limits.
- Validate provider responses.
- Restrict response sizes.
- Avoid unnecessary information sharing.
- Normalize external errors.
- Prevent provider responses from triggering privileged operations.
- Respect applicable access restrictions and provider policies.

External services must not receive personal information unless necessary for the requested operation.

## 14\. Logging and Error Handling

Logs must support troubleshooting without exposing sensitive information.

Never log:

- API keys.
- Access tokens.
- Session credentials.
- Passwords.
- Database credentials.
- Private personal information.
- Complete sensitive request payloads.

Use structured logs and appropriate execution identifiers.

Errors returned to users must not expose:

- Stack traces.
- Internal database details.
- Provider credentials.
- Infrastructure configuration.
- Internal implementation paths.

Security-relevant events should be recorded when appropriate.

## 15\. File and Export Security

Generated documents and exported files must follow secure handling practices.

- Validate file types.
- Apply file size limits.
- Generate safe filenames.
- Prevent path traversal.
- Restrict access to private exports.
- Use appropriate download authorization.
- Avoid exposing private storage objects through unrestricted public URLs.
- Avoid executing uploaded or generated content.

Only store persistent files when necessary.

Rendering untrusted content:

- Source text, excerpts, and AI-generated content shown in the interface must be rendered as escaped text, never as executable markup.
- External source links shown to users must use only HTTP or HTTPS schemes.
- Personas and product previews are generated from validated data only and must not embed external content.

Kiro Spec Export:

- Generate content only from persisted research results.
- Validate the output against a Zod schema before delivery.
- Deliver as an on-demand ZIP with safe, generated file names derived from a sanitized opportunity slug.
- Apply export limits to visitors and registered users.
- Verify ownership or valid anonymous session credentials before export.
- Downloading the opportunity file without an account is allowed, but it is subject to the same ownership checks and export limits.

## 16\. Security Testing

Security controls must be verified through automated and manual testing.

Priority areas:

- Authentication and authorization boundaries.
- RLS policies.
- Anonymous session ownership.
- SSRF protections.
- Prompt injection resistance.
- Input validation.
- Rate limiting.
- Secret exposure.
- SQL injection protection.
- Job execution permissions.
- Export access control.

Security tests must include negative cases and unauthorized access attempts.

A successful request must not be assumed secure merely because it returns the expected response.

## 17\. Security Incident Principles

When a security issue is identified:

1. Restrict the affected operation when necessary.
2. Prevent further unauthorized access.
3. Preserve relevant diagnostic information without exposing sensitive data.
4. Identify the affected resources.
5. Revoke or rotate compromised credentials when necessary.
6. Correct the underlying vulnerability.
7. Verify the fix through testing.

Security failures must not be silently ignored.

## 18\. Final Security Principle

Problem Hunter must maintain security across its frontend, backend, database, AI agents, external integrations, and asynchronous execution workflows.

**Final principle: Never trust external input, never expose privileged capabilities unnecessarily, and never allow convenience to bypass security boundaries.**