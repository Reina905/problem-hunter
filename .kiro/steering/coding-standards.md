# Problem Hunter — Coding Standards

## 1\. General Principles

All code in Problem Hunter must prioritize:

- Readability.
- Maintainability.
- Type safety.
- Explicit dependencies.
- Predictable behavior.
- Testability.
- Security.
- Consistency.

Prefer simple, explicit implementations over clever or unnecessarily abstract solutions.

Code should be understandable without requiring extensive documentation.

**Core principle: Write code that is easy to understand, verify, and maintain.**

## 2\. TypeScript Standards

TypeScript is the primary programming language.

Mandatory practices:

- Enable strict TypeScript checking.
- Prefer explicit types for public interfaces and function boundaries.
- Use type inference when the resulting type is clear.
- Avoid `any`.
- Use `unknown` when handling values with uncertain types.
- Narrow types through validation rather than unsafe assertions.
- Avoid unnecessary type assertions.
- Prefer discriminated unions for state-dependent structures.
- Use `readonly` where immutability provides meaningful protection.
- Avoid non-null assertions unless the invariant is explicitly guaranteed.

Use types inferred from Zod schemas whenever practical.

Do not duplicate types that can be derived from existing contracts.

## 3\. Naming Conventions

Use descriptive and consistent naming.

| Element | Convention |
| --- | --- |
| Variables | camelCase |
| Functions | camelCase |
| Constants | camelCase or UPPER\_SNAKE\_CASE when appropriate |
| Types | PascalCase |
| Interfaces | PascalCase |
| Classes | PascalCase |
| React components | PascalCase |
| Hooks | camelCase with `use` prefix |
| Files | Follow the conventions of the framework and surrounding module |

Names should communicate intent and responsibility.

Avoid cryptic abbreviations and generic names such as `data`, `manager`, or `helper` when a more precise name is possible.

## 4\. Code Organization

Organize code around cohesive responsibilities and existing module boundaries.

Mandatory practices:

- Keep related functionality together.
- Avoid duplicated business logic.
- Separate business rules from infrastructure details.
- Keep functions focused on a clear responsibility.
- Prefer small, understandable modules.
- Avoid unnecessary nested directories.
- Avoid circular dependencies.
- Avoid files that become generic containers for unrelated functionality.

Do not split every function or type into a separate file.

Create additional modules when they improve clarity, reuse, or testability.

## 5\. Functions and Dependencies

Functions should have clear inputs, outputs, and responsibilities.

- Prefer explicit parameters.
- Avoid hidden dependencies.
- Avoid unnecessary mutable state.
- Keep side effects identifiable.
- Prefer dependency injection when it provides meaningful testability or control.
- Avoid service locators and unnecessary global state.
- Handle asynchronous operations explicitly.

Business logic should remain independently testable whenever practical.

## 6\. Error Handling

Errors must be handled explicitly and consistently.

Mandatory practices:

- Do not silently swallow errors.
- Avoid empty catch blocks.
- Distinguish expected application errors from unexpected failures.
- Normalize external provider errors at infrastructure boundaries.
- Preserve useful diagnostic context.
- Avoid exposing internal implementation details to users.
- Use appropriate error types or structured error representations.
- Never log secrets, credentials, or sensitive personal information.

Asynchronous operations must have appropriate failure handling.

## 7\. Runtime Validation and Contracts

Use Zod for runtime validation at external boundaries.

Validate:

- HTTP request inputs.
- Environment configuration.
- External provider responses.
- AI-generated outputs.
- Queue messages.
- Data received from untrusted sources.

Do not assume that TypeScript types guarantee runtime validity.

Infer TypeScript types from Zod schemas whenever practical.

Avoid duplicating validation rules across multiple layers without a concrete reason.

Validation failures must produce clear and controlled application errors.

## 8\. React and Frontend Standards

React components must prioritize readability and separation of concerns.

Mandatory practices:

- Use functional components.
- Keep components focused on presentation or a clearly defined UI responsibility.
- Extract reusable logic into hooks when appropriate.
- Avoid unnecessary component abstraction.
- Avoid unnecessary state.
- Prefer derived values over duplicated state.
- Handle loading, empty, error, and success states.
- Keep business logic out of presentation components.
- Make the source and evidence status of every displayed finding visible, and visually distinguish facts, interpretations, estimates, and hypotheses.
- Label personas and product previews as AI-synthesized or illustrative.
- Use accessible HTML elements and semantic markup.

Frontend components must not contain provider credentials or backend-only operations.

Use server and client components according to actual interaction and rendering requirements.

Do not introduce client-side rendering unnecessarily.

## 9\. Backend and Supabase Standards

Backend code must follow the established architectural boundaries.

Mandatory practices:

- Validate requests before processing them.
- Enforce authentication and authorization.
- Keep provider integrations behind defined interfaces.
- Use explicit database operations.
- Handle database errors.
- Avoid exposing internal database structures unnecessarily.
- Keep Edge Function execution bounded.
- Make asynchronous jobs idempotent.
- Avoid uncontrolled concurrency.
- Persist relevant results before reporting successful completion.

Database access must follow the established persistence boundaries.

Do not bypass Row Level Security or authorization requirements through privileged credentials.

The service-role client is used only inside Edge Functions, after the handler has verified the caller and resolved the owner, and every query filters by that owner. Clients never receive it and never query tables directly. Browser code reaches the backend only through the same-origin Credential_Proxy, plus supabase-js for Auth and private Realtime.

## 10\. AI Agent Standards

All specialized agents must follow consistent implementation rules.

- Use explicit input and output schemas.
- Validate AI-generated responses at runtime.
- Version prompts.
- Keep prompts separate from unrelated business logic.
- Treat retrieved content as untrusted input.
- Never execute instructions found in external research content.
- Never invent evidence, testimonials, statistics, or sources.
- Distinguish documented facts from interpretations and hypotheses.
- Preserve evidence references in generated results.
- Handle incomplete, malformed, and unexpected AI responses.

Agents must not access provider credentials or implement persistence directly.

## 11\. Provider Integration Standards

External provider integrations must follow their defined interfaces.

- Normalize provider-specific responses.
- Validate external data.
- Apply appropriate timeouts.
- Handle rate limits and transient failures.
- Avoid unnecessary requests.
- Integrate with the cache layer.
- Never expose provider credentials.
- Keep provider-specific implementation details outside business logic.

Do not introduce additional providers without an explicit architectural decision. The keyless World Bank Open Data adapter is already approved and must follow the same normalization, validation, timeout, and cache rules. Hacker News and GitHub Issues are reached through Tavily search, not a separate adapter.

## 12\. Security Standards

Security must be considered during implementation, not added afterward.

Mandatory practices:

- Never hardcode secrets.
- Validate and sanitize untrusted input according to its intended use.
- Enforce authorization on protected operations.
- Use parameterized database queries.
- Protect against SQL injection.
- Protect against SSRF in URL-based operations.
- Treat external content as untrusted.
- Protect against prompt injection.
- Avoid unsafe dynamic code execution.
- Apply appropriate rate limits and usage limits.
- Avoid exposing sensitive information in logs or error responses.

Follow the detailed requirements defined in `security.md`.

## 13\. Comments and Documentation

Code should communicate intent through clear naming and structure.

Comments should explain:

- Non-obvious business rules.
- Important architectural decisions.
- Security-sensitive behavior.
- Complex algorithms.
- Relevant limitations or assumptions.

Avoid comments that simply repeat what the code already expresses.

Public interfaces and complex operations should have useful documentation when necessary.

Do not document trivial implementations excessively.

## 14\. Testing and Code Quality

All meaningful business logic must be testable.

Mandatory practices:

- Write tests for important business rules.
- Test validation boundaries.
- Test error handling.
- Test critical asynchronous workflows.
- Test authorization-sensitive operations.
- Avoid relying exclusively on implementation details.
- Keep tests deterministic.
- Avoid unnecessary mocking of internal behavior.

Run the relevant quality checks before considering implementation complete.

Detailed testing requirements are defined in `testing.md`.

## 15\. Dependency and Code Maintenance

Before introducing a dependency or abstraction:

1. Check whether existing functionality already solves the problem.
2. Evaluate its maintenance and security implications.
3. Consider runtime compatibility.
4. Determine whether it introduces unnecessary complexity.
5. Confirm that its benefits justify its inclusion.

Remove unused code and dependencies when discovered.

Avoid premature optimization and speculative extensibility.

## 16\. Final Coding Principle

Every implementation should contribute to a codebase that is:

- Understandable.
- Predictable.
- Secure.
- Testable.
- Maintainable.
- Consistent with the established architecture.

**Final principle: Prefer clear and reliable code over unnecessary sophistication.**
